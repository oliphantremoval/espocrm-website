import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createEmailSession } from '../lib/crm-auth-core.ts';
import { createEmptyState } from '../app/crm/model.ts';
import { createStripeTestFixture, signStripeTestEvent, stripeTestPreload } from './stripe-test-fixture.mjs';

// Use a temporary PostgreSQL database in-process. Install @electric-sql/pglite
// locally or pass its entry point as the first argument. No cloud URL is read.
const engine = process.argv[2] ? pathToFileURL(process.argv[2]).href : '@electric-sql/pglite';
const { PGlite } = await import(engine);
const database = new PGlite();
const inbox = [];
const ownerEmail = 'crm-owner@example.invalid';
const coOwnerEmail = 'crm-co-owner@example.invalid';
const managerEmail = 'crm-manager@example.invalid';
const notificationEmail = 'quote-notifications@example.invalid';
const ownerSecret = randomBytes(48).toString('base64url');
const ownerCookie = 'oliphant-crm-session=' + createEmailSession({ ownerEmail, sessionSecret: ownerSecret });
const databaseUrl = 'postgresql://local:local@ep-crm-test.crm-test.invalid/crm_test';
const publicHost = 'https://oliphant-crm-test.example.invalid';
const stripeKey = ['rk', 'test', randomBytes(24).toString('hex')].join('_');
const webhookSecret = ['whsec', randomBytes(24).toString('hex')].join('_');
const stripe = createStripeTestFixture(stripeKey);
const servers = [];
let app;
let serverOutput = '';

async function listen(server, hostname = '127.0.0.1') {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, hostname, resolve);
  });
  servers.push(server);
  return server.address().port;
}

function createMailbox() {
  return createServer((socket) => {
    let pending = '';
    let recipient = '';
    let message = null;
    socket.setEncoding('utf8');
    socket.write('220 localhost CRM test\r\n');
    socket.on('data', (chunk) => {
      pending += chunk;
      let index;
      while ((index = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, index).replace(/\r$/, '');
        pending = pending.slice(index + 1);
        if (message !== null) {
          if (line === '.') {
            inbox.push({ recipient, text: message.replace(/=\n/g, '').replace(/=3D/gi, '=') });
            message = null;
            socket.write('250 Accepted\r\n');
          } else message += line + '\n';
        } else if (/^RCPT TO:/i.test(line)) {
          recipient = line;
          socket.write('250 OK\r\n');
        } else if (/^DATA/i.test(line)) {
          message = '';
          socket.write('354 End with dot\r\n');
        } else if (/^QUIT/i.test(line)) socket.end('221 Goodbye\r\n');
        else socket.write('250 OK\r\n');
      }
    });
  });
}

function createSqlBridge() {
  // Give the app's Neon driver the same HTTP result shape it uses in production.
  const asText = Object.fromEntries([16, 20, 21, 23, 26, 114, 700, 701, 1082, 1114, 1184, 1700, 2950, 3802].map((oid) => [oid, String]));
  return createHttpServer(async (request, response) => {
    response.setHeader('Content-Type', 'application/json');
    try {
      const connection = new URL(request.headers['neon-connection-string']);
      assert.equal(connection.host, new URL(databaseUrl).host);
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const { query, params } = JSON.parse(Buffer.concat(chunks).toString());
      const result = await database.query(query, params, { rowMode: 'array', parsers: asText });
      response.end(JSON.stringify(result));
    } catch (error) {
      console.error('Local SQL bridge:', error.message);
      response.statusCode = 400;
      response.end(JSON.stringify({ message: error.message, code: error.code }));
    }
  });
}

async function waitForMail(email, pattern, index = 0) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const matches = inbox.filter((item) => item.recipient.includes(email) && pattern.test(item.text));
    if (matches.length > index) return matches[index].text.match(pattern);
    await delay(100);
  }
  throw new Error('Expected CRM email did not reach the loopback mailbox.');
}

try {
  for (const file of ['crm-team.sql', 'crm-owner-login.sql', 'crm-workspace.sql', 'customer-portal.sql', 'website-leads.sql', 'portal-invoices.sql']) {
    await database.exec(await readFile(new URL('../docs/sql/' + file, import.meta.url), 'utf8'));
  }
  const sqlPort = await listen(createSqlBridge());
  const smtpPort = await listen(createMailbox());
  const stripePort = await listen(stripe.server);
  const portReservation = createServer();
  const port = await listen(portReservation, 'localhost');
  await new Promise((resolve) => portReservation.close(resolve));
  servers.pop();

  const base = 'http://localhost:' + port;
  const cli = fileURLToPath(new URL('../node_modules/next/dist/bin/next', import.meta.url));
  const preload = [
    'const fetchBefore = globalThis.fetch;',
    'globalThis.fetch = (input, init) => fetchBefore(',
    'String(input) === "https://api.crm-test.invalid/sql" ? "http://127.0.0.1:' + sqlPort + '/sql" : input, init);',
    stripeTestPreload(stripePort),
  ].join('\n');
  const nodeOptions = '--import=data:text/javascript,' + encodeURIComponent(preload);
  app = spawn(process.execPath, [cli, 'dev', '--hostname', 'localhost', '--port', String(port)], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      NODE_OPTIONS: nodeOptions,
      NODE_ENV: 'development',
      VERCEL_ENV: 'development',
      ORSTORAGE_DATABASE_URL: databaseUrl,
      DATABASE_URL: databaseUrl,
      CRM_OWNER_EMAIL: ownerEmail,
      CRM_SESSION_SECRET: ownerSecret,
      CRM_PUBLIC_URL: publicHost,
      SMTP_EMAIL: 'sender@example.invalid',
      SMTP_PASSWORD: 'test-only',
      NOTIFICATION_EMAIL: notificationEmail,
      PORTAL_TEST_SMTP_PORT: String(smtpPort),
      STRIPE_SECRET_KEY: stripeKey,
      STRIPE_WEBHOOK_SECRET: webhookSecret,
      NEXT_TELEMETRY_DISABLED: '1',
    },
  });
  for (const stream of [app.stdout, app.stderr]) {
    stream.on('data', (chunk) => { serverOutput = (serverOutput + chunk).slice(-12000); });
  }

  function call(path, { method = 'GET', cookie, json, form, origin = base, idempotencyKey } = {}) {
    const headers = { Origin: origin };
    if (cookie) headers.Cookie = cookie;
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
    let body;
    if (json !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(json);
    }
    if (form !== undefined) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      body = new URLSearchParams(form);
    }
    return fetch(base + path, { method, headers, body, redirect: 'manual', signal: AbortSignal.timeout(30000) });
  }

  let ready = false;
  for (let attempt = 0; attempt < 80; attempt++) {
    if (app.exitCode !== null) throw new Error('Local CRM server exited.');
    try {
      if ((await call('/crm/login')).ok) {
        ready = true;
        break;
      }
    } catch { /* Server is still starting. */ }
    await delay(500);
  }
  assert.ok(ready, 'Local CRM server is ready.');

  async function expectStatus(path, status, options) {
    const response = await call(path, options);
    assert.equal(response.status, status, (options?.method ?? 'GET') + ' ' + path);
    return response;
  }

  const teamPath = '/api/crm/team';
  const leadsPath = '/api/crm/leads';
  const teamVerifyPath = '/crm/auth/team-verify';
  const workspacePath = '/api/crm/workspace';
  const newMember = (email, role) => ({ name: role === 'manager' ? 'Test Manager' : 'Test Co-owner', email, role });
  async function addMember(cookie, email, role, status = 201) {
    return (await (await expectStatus(teamPath, status, { method: 'POST', cookie, json: newMember(email, role) })).json()).member;
  }
  async function requestToken(email, index = 0) {
    const request = await expectStatus('/crm/auth/request-link', 303, { method: 'POST', form: { email } });
    assert.match(request.headers.get('location') ?? '', /[?&]sent=1/);
    const match = await waitForMail(email, /\/crm\/auth\/team-verify\?token=([A-Za-z0-9_-]{43})/, index);
    return match[1];
  }
  async function verify(token) {
    const result = await expectStatus(teamVerifyPath, 303, { method: 'POST', form: { token } });
    return { location: result.headers.get('location') ?? '', cookie: (result.headers.get('set-cookie') ?? '').split(';')[0] };
  }
  async function getWorkspace(cookie) {
    const result = await expectStatus(workspacePath, 200, { cookie });
    assert.match(result.headers.get('cache-control') ?? '', /no-store/);
    return result.json();
  }
  function putWorkspace(cookie, state, revision) {
    return call(workspacePath, { method: 'PUT', cookie, json: { state, revision } });
  }

  await expectStatus(teamPath, 401);
  await expectStatus(leadsPath, 401);
  await expectStatus(workspacePath, 401);
  await expectStatus(workspacePath, 403, { method: 'PUT', cookie: ownerCookie, json: {}, origin: publicHost });
  assert.deepEqual(await getWorkspace(ownerCookie), { state: null, revision: null });
  await addMember(ownerCookie, ownerEmail, 'co-owner', 409);
  const coOwner = await addMember(ownerCookie, coOwnerEmail, 'co-owner');
  await addMember(ownerCookie, coOwnerEmail, 'manager', 409);
  await expectStatus(teamPath + '/' + coOwner.id + '/invite', 200, { method: 'POST', cookie: ownerCookie });
  await waitForMail(coOwnerEmail, /\/crm\/login/);
  const coOwnerToken = await requestToken(coOwnerEmail);
  const confirmation = await call(teamVerifyPath + '?token=' + coOwnerToken);
  assert.equal(confirmation.status, 200, 'An opened sign-in link waits for confirmation.');
  const coOwnerSession = await verify(coOwnerToken);
  assert.match(coOwnerSession.location, /\/crm$/);
  assert.match(coOwnerSession.cookie, /^oliphant-crm-team=/);
  assert.match((await verify(coOwnerToken)).location, /error=link/, 'A sign-in link is one-use.');

  const manager = await addMember(coOwnerSession.cookie, managerEmail, 'manager');
  await addMember(coOwnerSession.cookie, 'forbidden@example.invalid', 'co-owner', 403);
  const coOwnerTeam = await (await expectStatus(teamPath, 200, { cookie: coOwnerSession.cookie })).json();
  assert.deepEqual(coOwnerTeam.members.map((member) => member.id), [manager.id]);
  const managerToken = await requestToken(managerEmail);
  const managerSession = await verify(managerToken);
  assert.match(managerSession.location, /\/crm$/);
  const managerOptions = { cookie: managerSession.cookie };
  await expectStatus(teamPath, 403, managerOptions);
  await expectStatus('/api/crm/website', 403, { ...managerOptions, method: 'PUT', json: {} });
  await expectStatus('/api/crm/portal/customers', 200, managerOptions);

  const customerInvoicesPath = '/api/portal/invoices';
  await expectStatus(customerInvoicesPath, 401);
  const billingCustomersPath = '/api/crm/portal/customers';
  async function addBillingCustomer(name, email) {
    const options = { cookie: ownerCookie };
    const { customer } = await (await expectStatus(billingCustomersPath, 201, {
      ...options, method: 'POST', json: { name, email, phone: '', address: '' },
    })).json();
    await expectStatus(billingCustomersPath + '/' + customer.id, 200, {
      ...options, method: 'PATCH', json: { enabled: true },
    });
    return customer;
  }
  async function billablePortalSession(email) {
    await expectStatus('/api/portal/auth/request-link', 303, { method: 'POST', form: { email } });
    const [, token] = await waitForMail(email, /\/api\/portal\/auth\/verify\?token=([A-Za-z0-9_-]{43})/);
    const result = await expectStatus('/api/portal/auth/verify', 303, { method: 'POST', form: { token } });
    assert.equal(new URL(result.headers.get('location'), base).pathname, '/portal');
    return { cookie: (result.headers.get('set-cookie') ?? '').split(';')[0] };
  }
  const billingCustomer = await addBillingCustomer('First Billing Test', 'billing-first@example.invalid');
  const secondCustomer = await addBillingCustomer('Second Billing Test', 'billing-second@example.invalid');
  const staffInvoicesPath = billingCustomersPath + '/' + billingCustomer.id + '/invoices';
  const draftInvoice = {
    id: randomUUID(), description: 'Oak removal and cleanup', amountCents: 17425,
    dueDate: new Date(Date.now() + 14 * 86400_000).toISOString().slice(0, 10),
  };
  await expectStatus(staffInvoicesPath, 401);
  await expectStatus(staffInvoicesPath, 403, { ...managerOptions, method: 'POST', json: draftInvoice });
  const invoiceRead = await (await expectStatus(staffInvoicesPath, 200, managerOptions)).json();
  assert.equal(invoiceRead.canPublish, false);
  assert.deepEqual(invoiceRead.invoices, []);
  const coOwnerRead = await (await expectStatus(staffInvoicesPath, 200, { cookie: coOwnerSession.cookie })).json();
  assert.equal(coOwnerRead.canPublish, true);
  assert.equal(coOwnerRead.paymentsReady, true);
  const ownerInvoiceOptions = { cookie: ownerCookie, method: 'POST', json: draftInvoice };
  await expectStatus(staffInvoicesPath, 403, { ...ownerInvoiceOptions, origin: publicHost });
  await expectStatus(staffInvoicesPath, 400, { ...ownerInvoiceOptions, json: { ...draftInvoice, amountCents: 0 } });
  const issued = await call(staffInvoicesPath, ownerInvoiceOptions);
  assert.ok([200, 201].includes(issued.status), 'The owner can publish an invoice.');
  const { invoice } = await issued.json();
  assert.equal(invoice.id, draftInvoice.id);
  assert.equal(invoice.description, draftInvoice.description);
  assert.equal(invoice.amountCents, draftInvoice.amountCents);
  assert.equal(invoice.amountRemainingCents, draftInvoice.amountCents);
  assert.equal(invoice.status, 'open');
  assert.equal(invoice.dueDate, draftInvoice.dueDate);
  assert.match(invoice.hostedUrl, /^https:\/\/invoice\.stripe\.com\//);
  const retried = await call(staffInvoicesPath, ownerInvoiceOptions);
  assert.ok([200, 201].includes(retried.status), 'A successful publish can be retried.');
  assert.equal((await retried.json()).invoice.id, invoice.id);
  await expectStatus(staffInvoicesPath, 409, { ...ownerInvoiceOptions, json: { ...draftInvoice, amountCents: 17500 } });
  assert.equal(stripe.customers.size, 1);
  assert.equal(stripe.invoices.size, 1);
  assert.equal(stripe.items.length, 1);
  assert.equal(stripe.items[0].amount, draftInvoice.amountCents);
  const [remoteInvoice] = stripe.invoices.values();
  assert.equal(remoteInvoice.collection_method, 'send_invoice');
  assert.equal(remoteInvoice.auto_advance, false);
  assert.equal(remoteInvoice.metadata.portal_invoice_id, invoice.id);
  const firstPortal = await billablePortalSession(billingCustomer.email);
  const secondPortal = await billablePortalSession(secondCustomer.email);
  const customerBills = await (await expectStatus(customerInvoicesPath, 200, firstPortal)).json();
  assert.equal(customerBills.invoices.length, 1);
  assert.equal(customerBills.invoices[0].id, invoice.id);
  assert.equal(customerBills.invoices[0].hostedUrl, invoice.hostedUrl);
  const isolatedBills = await (await expectStatus(customerInvoicesPath, 200, secondPortal)).json();
  const hostedInvoicePath = customerInvoicesPath + '/' + invoice.id + '/open';
  assert.equal((await expectStatus(hostedInvoicePath, 303, firstPortal)).headers.get('location'), invoice.hostedUrl);
  assert.match((await expectStatus(hostedInvoicePath, 303, secondPortal)).headers.get('location') ?? '', /\/portal\?invoice=unavailable$/);
  assert.match((await expectStatus(hostedInvoicePath, 303)).headers.get('location') ?? '', /\/portal\/login$/);
  assert.deepEqual(isolatedBills.invoices, []);
  await expectStatus(staffInvoicesPath, 401, firstPortal);

  const stripeWebhookURL = base + '/api/stripe/webhook';
  function postInvoiceEvent(body, signature) {
    return fetch(stripeWebhookURL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Stripe-Signature': signature },
      body,
      signal: AbortSignal.timeout(30000),
    });
  }
  const earlierInvoice = structuredClone(remoteInvoice);
  Object.assign(remoteInvoice, { status: 'paid', amount_remaining: 0, amount_paid: draftInvoice.amountCents });
  remoteInvoice.status_transitions.paid_at = Math.floor(Date.now() / 1000);
  const invoicePaidEvent = JSON.stringify({
    id: 'evt_fixturePaid', object: 'event', type: 'invoice.paid', livemode: false,
    created: Math.floor(Date.now() / 1000), data: { object: remoteInvoice },
  });
  assert.equal((await postInvoiceEvent(invoicePaidEvent, signStripeTestEvent(invoicePaidEvent, 'invalid-test-secret'))).status, 400);
  const beforeWebhook = await (await expectStatus(customerInvoicesPath, 200, firstPortal)).json();
  assert.equal(beforeWebhook.invoices[0].status, 'open', 'An invalid signature must not update the bill.');
  assert.ok((await postInvoiceEvent(invoicePaidEvent, signStripeTestEvent(invoicePaidEvent, webhookSecret))).ok);
  assert.ok((await postInvoiceEvent(invoicePaidEvent, signStripeTestEvent(invoicePaidEvent, webhookSecret))).ok, 'Duplicate signed event delivery is safe.');
  const lateEvent = JSON.stringify({
    id: 'evt_fixtureEarlier', object: 'event', type: 'invoice.updated', livemode: false,
    created: Math.floor(Date.now() / 1000) - 10, data: { object: earlierInvoice },
  });
  assert.ok((await postInvoiceEvent(lateEvent, signStripeTestEvent(lateEvent, webhookSecret))).ok);
  const settledBills = await (await expectStatus(customerInvoicesPath, 200, firstPortal)).json();
  assert.equal(settledBills.invoices[0].status, 'paid', 'A late open event must not regress the paid invoice.');
  assert.equal(settledBills.invoices[0].amountRemainingCents, 0);
  const settledStaff = await (await expectStatus(staffInvoicesPath, 200, managerOptions)).json();
  assert.equal(settledStaff.invoices[0].status, 'paid');
  console.log('PASS: owner invoice publishing, manager access, customer invoice isolation, Stripe idempotency and signed payment updates.');

  const portalCustomerPath = billingCustomersPath + '/' + billingCustomer.id;
  const ownerOptions = { cookie: ownerCookie };
  const remove = { ...ownerOptions, method: 'DELETE' };
  const allow = { ...ownerOptions, method: 'PATCH', json: { enabled: true } };
  await expectStatus('/api/portal/auth/request-link', 303, { method: 'POST', form: { email: billingCustomer.email } });
  const [, unusedLink] = await waitForMail(billingCustomer.email, /\/api\/portal\/auth\/verify\?token=([A-Za-z0-9_-]{43})/, 1);
  await expectStatus(portalCustomerPath, 401, { method: 'DELETE', ...firstPortal });
  await expectStatus(portalCustomerPath, 403, { ...remove, origin: publicHost });
  await expectStatus(portalCustomerPath, 200, remove);
  await expectStatus(portalCustomerPath, 200, remove);
  await expectStatus('/api/portal/me', 401, firstPortal);
  await expectStatus(customerInvoicesPath, 401, firstPortal);
  await expectStatus(customerInvoicesPath, 200, secondPortal);
  await expectStatus(portalCustomerPath, 404, allow);
  const activePortals = await (await expectStatus(billingCustomersPath, 200, ownerOptions)).json();
  assert.ok(!activePortals.customers.some(({ id }) => id === billingCustomer.id));
  const removedPortals = await (await expectStatus(billingCustomersPath + '?removed=1', 200, ownerOptions)).json();
  assert.equal(removedPortals.customers.find(({ id }) => id === billingCustomer.id)?.enabled, false);
  const duplicate = await (await expectStatus(billingCustomersPath, 409, {
    ...ownerOptions, method: 'POST', json: { name: billingCustomer.name, email: billingCustomer.email, phone: '', address: '' },
  })).json();
  assert.match(duplicate.error, /Removed portals/);
  const retainedInvoices = await (await expectStatus(staffInvoicesPath, 200, ownerOptions)).json();
  assert.equal(retainedInvoices.invoices[0]?.id, invoice.id);
  const restored = await (await expectStatus(portalCustomerPath, 200, {
    ...ownerOptions, method: 'PATCH', json: { restore: true },
  })).json();
  assert.equal(restored.customer.enabled, false);
  await expectStatus(portalCustomerPath, 200, allow);
  const invalidated = await expectStatus('/api/portal/auth/verify', 303, { method: 'POST', form: { token: unusedLink } });
  assert.match(invalidated.headers.get('location') ?? '', /\/portal\/login\?error=link$/);
  await expectStatus(customerInvoicesPath, 401, firstPortal);
  console.log('PASS: removing a portal revokes sessions and links, preserves invoices, and allows a restore with access off.');

  const leadRequest = {
    firstName: 'Retry', lastName: 'Customer', email: 'quote-retry@example.invalid', phone: '810-555-0110', company: 'Example address', message: 'A large branch needs pickup.',
  };
  const leadOptions = { method: 'POST', json: leadRequest, idempotencyKey: randomUUID() };
  const deliveries = await Promise.all([call('/api/lead', leadOptions), call('/api/lead', leadOptions)]);
  assert.ok(deliveries.every((response) => response.status === 200));
  const leadInbox = await (await expectStatus(leadsPath, 200, managerOptions)).json();
  assert.equal(leadInbox.nextCursor, null);
  assert.equal(leadInbox.list.length, 1);
  assert.equal(leadInbox.list[0].email, leadRequest.email);
  assert.equal(leadInbox.list[0].phone, leadRequest.phone);
  assert.equal(leadInbox.list[0].description, leadRequest.message);
  await waitForMail(notificationEmail, /Retry Customer/);
  await waitForMail(leadRequest.email, /We Received Your Quote Request/);
  assert.equal(inbox.filter((message) => message.recipient.includes(notificationEmail)).length, 1);
  assert.equal(inbox.filter((message) => message.recipient.includes(leadRequest.email)).length, 1);
  await expectStatus(leadsPath + '?before=9999999999999999999', 400, managerOptions);
  assert.deepEqual(await getWorkspace(managerSession.cookie), { state: null, revision: null });
  assert.equal((await putWorkspace(managerSession.cookie, createEmptyState(), null)).status, 403);
  assert.equal((await putWorkspace(ownerCookie, { ...createEmptyState(), demo: true }, null)).status, 400);

  const initial = createEmptyState();
  initial.settings.profile.ownerName = 'Primary Test Profile';
  initial.settings.business.name = 'Test Business';
  initial.settings.estimateDefaults.terms = 'Owner-only terms';
  initial.customers.push({ id: 'test-customer', name: 'Test Customer', email: '', phone: '', address: '', notes: '' });
  const activated = await putWorkspace(ownerCookie, initial, null);
  assert.equal(activated.status, 200, 'The primary owner activates a shared workspace.');
  assert.equal((await activated.json()).revision, 1);
  assert.equal((await putWorkspace(ownerCookie, initial, null)).status, 409, 'A second activation cannot replace data.');
  const managerSnapshot = await getWorkspace(managerSession.cookie);
  assert.equal(managerSnapshot.state.settings.profile.contactEmail, managerEmail);
  assert.equal(managerSnapshot.state.settings.business.name, 'Test Business');
  assert.notEqual(managerSnapshot.state.settings.estimateDefaults.terms, 'Owner-only terms');
  assert.equal(managerSnapshot.state.customers[0].name, 'Test Customer');

  const alternate = structuredClone(managerSnapshot.state);
  managerSnapshot.state.settings.business.name = 'Forbidden manager change';
  managerSnapshot.state.tasks.push({ id: 'manager-task', title: 'Manager edit', dueDate: '', done: false });
  alternate.tasks.push({ id: 'other-task', title: 'Concurrent edit', dueDate: '', done: false });
  const results = await Promise.all([
    putWorkspace(managerSession.cookie, managerSnapshot.state, managerSnapshot.revision),
    putWorkspace(managerSession.cookie, alternate, managerSnapshot.revision),
  ]);
  assert.deepEqual(results.map(({ status }) => status).sort(), [200, 409], 'Only one save can use a revision.');
  const ownerSnapshot = await getWorkspace(ownerCookie);
  assert.equal(ownerSnapshot.state.tasks.length, 1);
  assert.deepEqual(ownerSnapshot.state.settings, initial.settings);

  const coOwnerSnapshot = await getWorkspace(coOwnerSession.cookie);
  coOwnerSnapshot.state.settings.profile.ownerName = 'Forbidden co-owner profile change';
  coOwnerSnapshot.state.settings.business.name = 'Updated by co-owner';
  assert.equal((await putWorkspace(coOwnerSession.cookie, coOwnerSnapshot.state, coOwnerSnapshot.revision)).status, 200);
  const profile = (await getWorkspace(ownerCookie)).state.settings;
  assert.equal(profile.profile.ownerName, 'Primary Test Profile');
  assert.equal(profile.business.name, 'Updated by co-owner');

  await expectStatus(teamPath + '/' + manager.id, 200, { method: 'PATCH', cookie: ownerCookie, json: { enabled: false } });
  await expectStatus(workspacePath, 401, managerOptions);
  await expectStatus(teamPath + '/' + manager.id, 200, { method: 'PATCH', cookie: ownerCookie, json: { enabled: true } });
  await expectStatus(workspacePath, 401, managerOptions);
  assert.match((await verify(await requestToken(managerEmail, 1))).location, /\/crm$/);
  console.log('PASS: CRM invitations, one-use sign-in, role permissions, shared edits, revision conflicts, and session revocation.');

  const playwrightEntry = process.env.CRM_TEST_PLAYWRIGHT_ENTRY;
  const chrome = process.env.CRM_TEST_CHROME;
  if (playwrightEntry && chrome) {
    const { chromium } = await import(pathToFileURL(playwrightEntry).href);
    const browser = await chromium.launch({ executablePath: chrome, headless: true });
    try {
      const ownerContext = await browser.newContext();
      await ownerContext.addCookies([{ name: 'oliphant-crm-session', value: ownerCookie.split('=')[1], url: base }]);
      const ownerPage = await ownerContext.newPage();
      ownerPage.setDefaultTimeout(10_000);
      await ownerPage.goto(base + '/crm');
      await ownerPage.getByRole('navigation', { name: 'CRM navigation' }).getByRole('button', { name: 'Settings', exact: true }).click();
      await ownerPage.getByRole('tab', { name: 'Team', exact: true }).click();
      await ownerPage.getByRole('heading', { name: 'Team access' }).waitFor();
      await ownerPage.getByText(managerEmail, { exact: true }).waitFor();
      const browserInviteEmail = 'crm-browser-invite@example.invalid';
      const addForm = ownerPage.locator('form').filter({ has: ownerPage.getByRole('button', { name: 'Add team member' }) });
      await addForm.getByLabel('Full name').fill('Browser Test Co-owner');
      await addForm.getByLabel('Work email').fill(browserInviteEmail);
      await addForm.getByRole('combobox').selectOption('co-owner');
      await addForm.getByRole('button', { name: 'Add team member' }).click();
      await ownerPage.getByText(browserInviteEmail, { exact: true }).waitFor();
      await ownerPage.getByRole('button', { name: 'Send invitation to Browser Test Co-owner' }).click();
      await waitForMail(browserInviteEmail, /\/crm\/login/);
      const quotePage = await browser.newPage();
      await quotePage.goto(base + '/#quote');
      const quoteForm = quotePage.locator('#quote form');
      await quoteForm.getByPlaceholder('First Name').fill('Browser');
      await quoteForm.getByPlaceholder('Last Name').fill('Quote');
      await quoteForm.getByPlaceholder('Email Address').fill('quote-browser@example.invalid');
      await quoteForm.getByPlaceholder('Phone Number').fill('810-555-0109');
      await quoteForm.getByPlaceholder('Address or Company').fill('Test address');
      await quoteForm.getByPlaceholder('Tell us what needs removed').fill('Please quote a fallen tree.');
      await quoteForm.getByRole('button').click();
      await quotePage.getByRole('status').getByText('Your request was submitted successfully.').waitFor();
      await quotePage.close();
      await ownerPage.getByRole('navigation', { name: 'CRM navigation' }).getByRole('button', { name: /^Leads & jobs/ }).click();
      await ownerPage.getByRole('heading', { name: 'Website lead inbox' }).waitFor();
      await ownerPage.getByText('Browser Quote', { exact: true }).waitFor();
      await ownerPage.getByText('Please quote a fallen tree.').waitFor();
      await waitForMail(notificationEmail, /Browser Quote/);
      await waitForMail('quote-browser@example.invalid', /We Received Your Quote Request/);
      console.log('PASS: submitting the website quote form adds the request to the owner inbox and sends both emails.');
      await ownerContext.close();

      const managerPage = await browser.newPage();
      managerPage.setDefaultTimeout(10_000);
      const managerBrowserToken = await requestToken(managerEmail, 2);
      await managerPage.goto(base + teamVerifyPath + '?token=' + managerBrowserToken);
      await managerPage.getByRole('button', { name: 'Sign in to the CRM' }).click();
      await managerPage.waitForURL(base + '/crm');
      const managerNav = managerPage.getByRole('navigation', { name: 'CRM navigation' });
      await managerNav.getByRole('button', { name: 'Customers', exact: true }).click();
      await managerPage.getByText('Test Customer', { exact: true }).waitFor();
      assert.equal(await managerNav.getByRole('button', { name: 'Settings', exact: true }).count(), 0);
      console.log('PASS: create and invite a co-owner from Settings, native email confirmation, and manager workspace access in Chrome.');

      const portalEmail = 'portal-browser-test@example.invalid';
      const customersPath = '/api/crm/portal/customers';
      const { customer } = await (await expectStatus(customersPath, 201, {
        method: 'POST', cookie: ownerCookie, json: { name: 'Portal Test Customer', email: portalEmail, phone: '', address: '' },
      })).json();
      await expectStatus(customersPath + '/' + customer.id, 200, {
        method: 'PATCH', cookie: ownerCookie, json: { enabled: true },
      });
      await expectStatus(customersPath + '/' + customer.id + '/jobs', 201, {
        method: 'POST', cookie: ownerCookie, json: {
          title: 'Portal browser test project', service: 'Tree removal', status: 'Scheduled',
          scheduledDate: '2026-12-03', scheduledTime: '09:00', description: 'Customer-visible project details',
        },
      });

      const portalVerifyPath = '/api/portal/auth/verify';
      const portalPage = await browser.newPage();
      portalPage.setDefaultTimeout(10_000);
      await portalPage.goto(base + '/portal/login');
      await portalPage.getByLabel('Email address').fill(portalEmail);
      await portalPage.getByRole('button', { name: 'Email me a sign-in link' }).click();
      await portalPage.getByRole('status').getByText('If your email has access', { exact: false }).waitFor();
      const [, portalToken] = await waitForMail(portalEmail, /\/api\/portal\/auth\/verify\?token=([A-Za-z0-9_-]{43})/);
      await expectStatus(portalVerifyPath, 403, {
        method: 'POST', origin: 'https://unrelated.example.invalid', form: { token: portalToken },
      });

      await portalPage.goto(base + portalVerifyPath + '?token=' + portalToken);
      const [confirmed] = await Promise.all([
        portalPage.waitForResponse((response) => response.url() === base + portalVerifyPath && response.request().method() === 'POST'),
        portalPage.getByRole('button', { name: 'Continue securely' }).click(),
      ]);
      const confirmationHeaders = await confirmed.request().allHeaders();
      assert.equal(confirmed.status(), 303, 'The native customer confirmation form must redirect to the portal.');
      assert.equal(confirmationHeaders.origin, base, 'The native confirmation sends its same-origin Origin header.');
      assert.ok(!confirmationHeaders.referer?.includes(portalToken), 'The confirmation Referer never includes the sign-in token.');
      await portalPage.waitForURL(base + '/portal');
      await portalPage.getByRole('heading', { name: 'Portal browser test project' }).waitFor();
      const replay = await expectStatus(portalVerifyPath, 303, { method: 'POST', form: { token: portalToken } });
      assert.match(replay.headers.get('location') ?? '', /error=link/, 'A used customer sign-in link cannot be replayed.');
      console.log('PASS: customer email sign-in and native confirmation open the portal without exposing the sign-in token.');
    } finally {
      await browser.close();
    }
  }
  await database.exec(`
    INSERT INTO crm_website_leads (id, first_name, last_name, email, phone, company, message)
    SELECT gen_random_uuid(), 'Pagination', 'Fixture', 'fixture@example.invalid', '810-555-0100', '', 'Test quote'
    FROM generate_series(1, 50);
  `);
  const newer = await (await expectStatus(leadsPath, 200, { cookie: ownerCookie })).json();
  assert.equal(newer.list.length, 50);
  assert.ok(newer.nextCursor);
  const older = await (await expectStatus(leadsPath + '?before=' + newer.nextCursor, 200, { cookie: ownerCookie })).json();
  assert.ok(older.list.some((lead) => lead.email === leadRequest.email));
  assert.equal(older.nextCursor, null);
  assert.equal(new Set([...newer.list, ...older.list].map((lead) => lead.id)).size, newer.list.length + older.list.length);
  console.log('PASS: staff-only inbox access, retry deduplication, email delivery, and access to older requests.');

  const passwordPath = '/crm/auth/password';
  const loginPath = '/crm/auth/login';
  const credentials = { username: 'Test.Owner', password: randomBytes(24).toString('base64url') };
  const setupForm = { ...credentials, confirmPassword: credentials.password, remember: '1' };
  function readCookie(response, name) {
    const header = response.headers.getSetCookie().find(value => value.startsWith(name + '='));
    assert.ok(header, 'Expected a ' + name + ' cookie.');
    assert.match(header, /;\s*HttpOnly/i);
    return { header, cookie: header.split(';')[0] };
  }
  function ownerSession(response, remember) {
    assert.match(response.headers.get('location') ?? '', /\/crm$/);
    const { header, cookie } = readCookie(response, 'oliphant-crm-session');
    if (remember) assert.match(header, /;\s*Max-Age=2592000(?:;|$)/i);
    else assert.doesNotMatch(header, /;\s*(?:Max-Age|Expires)=/i);
    return cookie;
  }
  async function requestSetup(index) {
    const sent = await expectStatus('/crm/auth/request-link', 303, {
      method: 'POST', form: { email: ownerEmail, purpose: 'setup' },
    });
    assert.match(sent.headers.get('location') ?? '', /\/crm\/login\?setup=1&sent=1$/);
    const [, token] = await waitForMail(ownerEmail, /\/crm\/auth\/password\?token=([A-Za-z0-9_-]{43})/, index);
    const link = passwordPath + '?token=' + token;
    await expectStatus(link, 303); // A link scanner must not consume the owner's proof.
    const opened = await expectStatus(link, 303);
    assert.match(opened.headers.get('location') ?? '', /\/crm\/login\/setup$/);
    const { cookie } = readCookie(opened, 'oliphant-crm-setup');
    await expectStatus(workspacePath, 401, { cookie });
    const setupPage = await expectStatus('/crm/login/setup', 200, { cookie });
    assert.match(await setupPage.text(), /<meta name="referrer" content="strict-origin"/);
    return cookie;
  }
  async function expectAuthError(path, form, error, cookie) {
    const rejected = await expectStatus(path, 303, { method: 'POST', cookie, form });
    assert.equal(new URL(rejected.headers.get('location'), base).searchParams.get('error'), error);
    assert.ok(!rejected.headers.getSetCookie().some(value => /^oliphant-crm-session=[^;]/.test(value)));
  }

  const loginHtml = await (await expectStatus('/crm/login', 200)).text();
  assert.match(loginHtml, /name="username"/);
  assert.match(loginHtml, /name="password"/);
  assert.match(loginHtml, /name="remember"/);
  assert.doesNotMatch(loginHtml, /<input[^>]*name="remember"[^>]*checked/i);
  const setupHtml = await (await expectStatus('/crm/login?setup=1', 200)).text();
  assert.match(setupHtml, /name="purpose" value="setup"/);
  const stranger = 'not-the-owner@example.invalid';
  const unknownSetup = await expectStatus('/crm/auth/request-link', 303, {
    method: 'POST', form: { email: stranger, purpose: 'setup' },
  });
  assert.match(unknownSetup.headers.get('location') ?? '', /setup=1&sent=1$/);
  assert.ok(!inbox.some(mail => mail.recipient.includes(stranger)));
  await expectAuthError(passwordPath, setupForm, 'link');
  await expectAuthError(passwordPath, setupForm, 'link', coOwnerSession.cookie);
  const setupCookie = await requestSetup(0);
  const setupRequest = { method: 'POST', form: setupForm, cookie: setupCookie };
  await expectStatus(passwordPath, 403, { ...setupRequest, origin: publicHost });
  await expectStatus(passwordPath, 403, { ...setupRequest, origin: 'null' });
  await expectAuthError(passwordPath, { ...setupForm, confirmPassword: 'different' }, 'mismatch', setupCookie);
  await expectAuthError(passwordPath, { ...setupForm, username: 'x' }, 'details', setupCookie);
  async function saveInBrowser() {
    const { chromium } = await import(pathToFileURL(playwrightEntry).href);
    const browser = await chromium.launch({ executablePath: chrome, headless: true });
    try {
      const page = await browser.newPage();
      page.setDefaultTimeout(15000);
      const [, token] = await waitForMail(ownerEmail, /\/crm\/auth\/password\?token=([A-Za-z0-9_-]{43})/);
      await page.goto(base + passwordPath + '?token=' + token);
      await page.waitForURL(base + '/crm/login/setup');
      await page.getByLabel('Username', { exact: true }).fill(credentials.username);
      await page.getByLabel('New password', { exact: true }).fill(credentials.password);
      await page.getByLabel('Confirm password', { exact: true }).fill(credentials.password);
      await page.getByRole('checkbox', { name: 'Keep me signed in for 30 days' }).check();
      const [response] = await Promise.all([
        page.waitForResponse(r => r.url() === base + passwordPath && r.request().method() === 'POST'),
        page.getByRole('button', { name: 'Save and sign in' }).click(),
      ]);
      const headers = await response.request().allHeaders();
      assert.equal(response.status(), 303, 'Native owner setup should redirect to the CRM. Origin: ' + headers.origin);
      assert.equal(headers.origin, base);
      assert.ok(!headers.referer?.includes(token), 'Do not expose setup tokens through the referrer.');
      await page.waitForURL(base + '/crm');
      await page.getByRole('navigation', { name: 'CRM navigation' }).waitFor();
      const session = (await page.context().cookies()).find(c => c.name === 'oliphant-crm-session');
      assert.ok(session?.httpOnly && session.expires > Date.now() / 1000 + 29 * 86400);
      console.log('PASS: submitting the owner setup form in Chrome opens the CRM with a remembered session.');
      return session.name + '=' + session.value;
    } finally {
      await browser.close();
    }
  }
  const saved = playwrightEntry && chrome
    ? await saveInBrowser()
    : ownerSession(await expectStatus(passwordPath, 303, setupRequest), true);
  await getWorkspace(saved);
  await expectStatus(workspacePath, 401, { cookie: ownerCookie });
  await getWorkspace(coOwnerSession.cookie);
  await expectAuthError(passwordPath, setupForm, 'link', setupCookie);
  await expectStatus(loginPath, 403, { method: 'POST', form: credentials, origin: publicHost });
  await expectAuthError(loginPath, { ...credentials, password: credentials.password + 'x' }, 'invalid');
  await expectAuthError(loginPath, { ...credentials, username: 'Another.Owner' }, 'invalid');
  const temporary = ownerSession(await expectStatus(loginPath, 303, {
    method: 'POST', form: { ...credentials, username: credentials.username.toLowerCase() },
  }), false);
  await getWorkspace(temporary);
  const remembered = ownerSession(await expectStatus(loginPath, 303, {
    method: 'POST', form: { ...credentials, remember: '1' },
  }), true);
  await getWorkspace(remembered);
  await expectStatus('/crm/auth/logout', 303, { method: 'POST', cookie: remembered });
  await expectStatus(workspacePath, 401, { cookie: remembered });
  await getWorkspace(temporary);
  const newPassword = randomBytes(24).toString('base64url');
  const changed = ownerSession(await expectStatus(passwordPath, 303, {
    method: 'POST', cookie: await requestSetup(1),
    form: { username: credentials.username, password: newPassword, confirmPassword: newPassword },
  }), false);
  await getWorkspace(changed);
  await expectStatus(workspacePath, 401, { cookie: saved });
  await expectStatus(workspacePath, 401, { cookie: temporary });
  await expectAuthError(loginPath, credentials, 'invalid');
  const freshSession = ownerSession(await expectStatus(loginPath, 303, {
    method: 'POST', form: { ...credentials, password: newPassword },
  }), false);
  await getWorkspace(freshSession);
  const expiredSetup = await requestSetup(2);
  await database.exec("UPDATE crm_owner_tokens SET expires_at = now() - interval '1 second'");
  await expectAuthError(passwordPath, setupForm, 'link', expiredSetup);
  await expectStatus(workspacePath, 401, { cookie: freshSession });
  for (let attempt = 0; attempt < 4; attempt++) await expectAuthError(loginPath, credentials, 'invalid');
  await expectAuthError(loginPath, credentials, 'limited');
  console.log('PASS: owner setup, password login, optional 30-day sessions, logout, reset, expiration and rate limits.');
} catch (error) {
  console.error(error.message);
  console.error(serverOutput.replace(/token=[A-Za-z0-9_-]{43}/g, 'token=[redacted]'));
  process.exitCode = 1;
} finally {
  if (app) app.kill();
  for (const server of servers) {
    server.close();
    server.closeAllConnections?.();
  }
  await database.close();
}
