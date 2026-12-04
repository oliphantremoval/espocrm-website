import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';

export function stripeTestPreload(port) {
  return [
    'const fetchBeforeStripe = globalThis.fetch;',
    'globalThis.fetch = (input, init) => {',
    '  const requestUrl = input instanceof Request ? input.url : String(input);',
    '  if (!requestUrl.startsWith("https://api.stripe.com/")) return fetchBeforeStripe(input, init);',
    '  const url = new URL(requestUrl);',
    '  const local = "http://127.0.0.1:' + port + '" + url.pathname + url.search;',
    '  return input instanceof Request ? fetchBeforeStripe(new Request(local, input), init) : fetchBeforeStripe(local, init);',
    '};',
  ].join('\n');
}

export function signStripeTestEvent(payload, secret) {
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHmac('sha256', secret).update(`${timestamp}.${payload}`).digest('hex');
  return `t=${timestamp},v1=${signature}`;
}

export function createStripeTestFixture(apiKey) {
  const customers = new Map();
  const invoices = new Map();
  const items = [];
  const idempotency = new Map();

  function metadata(params) {
    return Object.fromEntries([...params].filter(([key]) => key.startsWith('metadata[')).map(([key, value]) => [key.slice(9, -1), value]));
  }

  function dispatch(method, path, params) {
    if (method === 'POST' && path === '/v1/customers') {
      const id = 'cus_fixture' + (customers.size + 1);
      const customer = { id, object: 'customer', name: params.get('name'), email: params.get('email'), metadata: metadata(params) };
      customers.set(id, customer);
      return customer;
    }
    if (method === 'POST' && path === '/v1/invoices') {
      const id = 'in_fixture' + (invoices.size + 1);
      const invoice = {
        id, object: 'invoice', customer: params.get('customer'), status: 'draft',
        collection_method: params.get('collection_method'), auto_advance: params.get('auto_advance') === 'true',
        metadata: metadata(params), description: params.get('description'),
        amount_due: 0, amount_remaining: 0, amount_paid: 0, subtotal: 0, total: 0,
        currency: params.get('currency') ?? 'usd', number: null, hosted_invoice_url: null,
        due_date: params.has('due_date') ? Number(params.get('due_date')) : null,
        created: Math.floor(Date.now() / 1000), livemode: false,
        status_transitions: { finalized_at: null, paid_at: null },
        lines: { object: 'list', data: [], has_more: false },
      };
      invoices.set(id, invoice);
      return invoice;
    }
    if (method === 'POST' && path === '/v1/invoiceitems') {
      const id = 'ii_fixture' + (items.length + 1);
      const invoice = invoices.get(params.get('invoice'));
      if (!invoice || invoice.customer !== params.get('customer')) throw new Error('Invoice item must belong to this invoice and customer.');
      const amount = Number(params.get('amount'));
      const item = { id, object: 'invoiceitem', amount, currency: params.get('currency'), description: params.get('description'), invoice: invoice.id };
      items.push(item);
      invoice.lines.data.push(item);
      invoice.amount_due += amount;
      invoice.amount_remaining += amount;
      invoice.subtotal += amount;
      invoice.total += amount;
      return item;
    }
    const match = /^\/v1\/invoices\/(in_fixture\d+)(?:\/(finalize))?$/.exec(path);
    if (!match) throw new Error('Unexpected Stripe API operation ' + method + ' ' + path);
    const invoice = invoices.get(match[1]);
    if (!invoice) throw new Error('Stripe invoice was not found.');
    if (method === 'GET' && !match[2]) return invoice;
    if (method === 'POST' && match[2] === 'finalize') {
      if (invoice.status !== 'draft') throw new Error('Invoice has already been finalized.');
      if (params.get('auto_advance') !== 'false') throw new Error('Publishing in the portal must not request automatic invoice delivery.');
      Object.assign(invoice, {
        status: 'open',
        number: 'MOCK-' + invoice.id.slice('in_fixture'.length),
        hosted_invoice_url: 'https://invoice.stripe.com/i/acct_fixture/' + invoice.id,
        status_transitions: { ...invoice.status_transitions, finalized_at: Math.floor(Date.now() / 1000) },
      });
      return invoice;
    }
    throw new Error('Unexpected Stripe invoice operation.');
  }

  const server = createServer(async (request, response) => {
    response.setHeader('Content-Type', 'application/json');
    try {
      if (request.headers.authorization !== 'Bearer ' + apiKey) throw new Error('Invalid test Stripe key.');
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const path = new URL(request.url, 'http://stripe.test').pathname;
      const key = request.headers['idempotency-key'];
      if (request.method === 'POST' && !key) throw new Error('Stripe writes require an idempotency key.');
      const body = Buffer.concat(chunks).toString();
      const prior = key ? idempotency.get(key) : undefined;
      if (prior) {
        if (prior.path !== path || prior.body !== body) throw new Error('An idempotency key was reused with different request data.');
        response.end(prior.json);
        return;
      }
      const result = dispatch(request.method, path, new URLSearchParams(body));
      const json = JSON.stringify(result);
      if (key) idempotency.set(key, { path, body, json });
      response.end(json);
    } catch (error) {
      response.statusCode = 400;
      response.end(JSON.stringify({ error: { type: 'invalid_request_error', message: error.message } }));
    }
  });
  return { server, customers, invoices, items };
}
