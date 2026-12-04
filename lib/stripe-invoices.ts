import "server-only";

import { randomUUID } from "node:crypto";
import Stripe from "stripe";
import { field, portalDb, record, uuid } from "./portal-db";

export const invoiceEvents = [
  "invoice.finalized",
  "invoice.updated",
  "invoice.paid",
  "invoice.payment_failed",
  "invoice.payment_succeeded",
  "invoice.voided",
  "invoice.marked_uncollectible",
] as const;

export function stripeBillingConfig() {
  if (process.env.VERCEL_ENV === "preview") return null;
  const key = process.env.STRIPE_SECRET_KEY;
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  const livemode = process.env.VERCEL_ENV === "production";
  if (!key?.match(livemode ? /^(rk|sk)_live_\S+$/ : /^(rk|sk)_test_\S+$/) || !webhookSecret?.match(/^whsec_\S+$/)) return null;
  return { key, webhookSecret, livemode };
}

type BillingConfig = NonNullable<ReturnType<typeof stripeBillingConfig>>;

export function stripeClient(config: BillingConfig) {
  return new Stripe(config.key, {
    httpClient: Stripe.createFetchHttpClient(),
    maxNetworkRetries: 1,
    timeout: 8_000,
    appInfo: { name: "Oliphant Removal CRM" },
  });
}

const checkoutHosts = new Set(["invoice.stripe.com", "billing.stripe.com"]);
export function hostedInvoiceUrl(value: unknown) {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && checkoutHosts.has(url.hostname) && !url.port && !url.username && !url.password
      ? url.href : null;
  } catch {
    return null;
  }
}

type Row = Record<string, unknown>;
export function portalInvoice(row: Row) {
  return {
    id: row.id,
    description: row.description,
    amountCents: Number(row.stripe_total_cents ?? row.amount_cents),
    amountRemainingCents: Number(row.remaining_cents ?? row.amount_cents),
    dueDate: row.due_date_text,
    status: row.status,
    number: row.stripe_number,
    hostedUrl: hostedInvoiceUrl(row.stripe_hosted_url),
  };
}

export function parseInvoice(value: unknown) {
  if (!record(value) || typeof value.id !== "string" || !uuid(value.id)) throw new Error("Invalid invoice identifier.");
  const description = field(value.description, 200, true);
  const amount = value.amountCents;
  if (typeof amount !== "number" || !Number.isInteger(amount) || amount < 100 || amount > 99_999_999) {
    throw new Error("Enter an amount between $1.00 and $999,999.99.");
  }
  const date = field(value.dueDate, 10, true);
  const dateTime = Date.parse(date + "T23:59:59Z");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(dateTime) || new Date(dateTime).toISOString().slice(0, 10) !== date) {
    throw new Error("Enter a valid due date.");
  }
  return { id: value.id.toLowerCase(), description, amount, date, dueAt: Math.floor(dateTime / 1000) };
}

export class InvoiceActionError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

const resumeWindow = 20 * 60 * 60 * 1_000;
const tooOld = (created: unknown) => Date.now() - new Date(String(created)).getTime() > resumeWindow;

function confirmedInvoice(row: Record<string, unknown>) {
  const invoice = portalInvoice(row);
  if (invoice.status === "publishing") throw new InvoiceActionError("Invoice publishing could not be confirmed. Refresh the list before retrying.", 503);
  if (invoice.status === "open" && !invoice.hostedUrl) {
    throw new InvoiceActionError("Stripe opened the invoice without a payment link. Check your Stripe invoice settings.", 503);
  }
  return invoice;
}

export async function syncStripeInvoice(invoice: Stripe.Invoice, livemode: boolean, startedAt: string) {
  const localId = invoice.metadata?.portal_invoice_id;
  const stripeCustomerId = typeof invoice.customer === "string" ? invoice.customer : invoice.customer?.id;
  if (!localId || !uuid(localId) || !stripeCustomerId || invoice.currency !== "usd" || invoice.livemode !== livemode ||
      invoice.status === null || invoice.status === "draft") return;
  const sql = portalDb();
  // Fetching Stripe's current invoice for each event makes replays safe.
  await sql`
    UPDATE portal_invoices i
    SET status = ${invoice.status}, stripe_number = ${invoice.number ?? null},
        stripe_hosted_url = ${hostedInvoiceUrl(invoice.hosted_invoice_url)},
        stripe_total_cents = ${invoice.total}, remaining_cents = ${invoice.amount_remaining},
        synced_from = ${startedAt}::timestamptz
    FROM portal_billing_customers b
    WHERE i.id = ${localId} AND i.stripe_invoice_id = ${invoice.id}
      AND b.id = i.billing_customer_id AND b.stripe_customer_id = ${stripeCustomerId}
      AND (i.synced_from IS NULL OR i.synced_from <= ${startedAt}::timestamptz)
  `;
}

export async function publishInvoice(customerId: string, draft: ReturnType<typeof parseInvoice>, config: BillingConfig) {
  const sql = portalDb();
  const findInvoice = () => sql`
    SELECT i.*, i.due_date::text AS due_date_text, b.email, b.name, b.stripe_customer_id,
      b.created_at AS billing_created_at
    FROM portal_invoices i
    JOIN portal_billing_customers b ON b.id = i.billing_customer_id
    WHERE i.id = ${draft.id} AND i.customer_id = ${customerId}
  `;
  let [row] = await findInvoice();
  if (!row) {
    if (draft.dueAt <= Date.now() / 1000) throw new InvoiceActionError("Choose a due date today or later.", 400);
    const [billing] = await sql`
      INSERT INTO portal_billing_customers (id, customer_id, email, name)
      SELECT ${randomUUID()}, id, email, name FROM portal_customers WHERE id = ${customerId} AND enabled
      ON CONFLICT (customer_id, email) DO UPDATE SET email = EXCLUDED.email
      RETURNING id
    `;
    if (!billing) throw new InvoiceActionError("Enable this customer's portal access before publishing an invoice.", 409);
    await sql`
      INSERT INTO portal_invoices (id, customer_id, billing_customer_id, description, amount_cents, due_date)
      SELECT ${draft.id}, c.id, b.id, ${draft.description}, ${draft.amount}, ${draft.date}::date
      FROM portal_customers c JOIN portal_billing_customers b ON b.customer_id = c.id AND b.email = c.email
      WHERE c.id = ${customerId} AND c.enabled AND b.id = ${billing.id}
      ON CONFLICT (id) DO NOTHING
    `;
    [row] = await findInvoice();
  }
  if (!row || row.description !== draft.description || row.amount_cents !== draft.amount || row.due_date_text !== draft.date) {
    throw new InvoiceActionError("That invoice request has changed. Refresh the list and try again.", 409);
  }
  if (row.status !== "publishing") return confirmedInvoice(row);
  const [customer] = await sql`SELECT id FROM portal_customers WHERE id = ${customerId} AND enabled AND email = ${row.email}`;
  if (!customer) throw new InvoiceActionError("The customer's portal access or email changed. Review their details before publishing.", 409);
  if (tooOld(row.created_at) && (!row.stripe_invoice_id || !row.stripe_item_id)) {
    throw new InvoiceActionError("This invoice needs review in Stripe before it can be published. Check for an existing draft there.", 409);
  }

  const stripe = stripeClient(config);
  let stripeCustomerId: string = row.stripe_customer_id;
  if (!stripeCustomerId) {
    if (tooOld(row.billing_created_at)) throw new InvoiceActionError("This customer needs review in Stripe before publishing an invoice.", 409);
    const billingCustomer = await stripe.customers.create({
      name: row.name,
      email: row.email,
      metadata: { portal_customer_id: customerId },
    }, { idempotencyKey: `oliphant:customer:${row.billing_customer_id}` });
    stripeCustomerId = billingCustomer.id;
    await sql`
      UPDATE portal_billing_customers SET stripe_customer_id = ${stripeCustomerId}
      WHERE id = ${row.billing_customer_id} AND stripe_customer_id IS NULL
    `;
  }

  const startedAt = new Date().toISOString();
  let invoice = row.stripe_invoice_id
    ? await stripe.invoices.retrieve(row.stripe_invoice_id)
    : await stripe.invoices.create({
      customer: stripeCustomerId,
      auto_advance: false,
      collection_method: "send_invoice",
      due_date: draft.dueAt,
      pending_invoice_items_behavior: "exclude",
      metadata: { portal_invoice_id: draft.id },
    }, { idempotencyKey: `oliphant:invoice:${draft.id}:draft` });

  if (!row.stripe_invoice_id) {
    await sql`UPDATE portal_invoices SET stripe_invoice_id = ${invoice.id} WHERE id = ${draft.id} AND stripe_invoice_id IS NULL`;
  }
  if (invoice.status === "draft") {
    if (!row.stripe_item_id) {
      const item = await stripe.invoiceItems.create({
        invoice: invoice.id,
        customer: stripeCustomerId,
        currency: "usd",
        amount: draft.amount,
        description: draft.description,
      }, { idempotencyKey: `oliphant:invoice:${draft.id}:item` });
      await sql`UPDATE portal_invoices SET stripe_item_id = ${item.id} WHERE id = ${draft.id} AND stripe_item_id IS NULL`;
    }
    invoice = await stripe.invoices.finalizeInvoice(invoice.id, { auto_advance: false }, {
      idempotencyKey: `oliphant:invoice:${draft.id}:finalize`,
    });
  }
  await syncStripeInvoice(invoice, config.livemode, startedAt);
  const [saved] = await sql`SELECT *, due_date::text AS due_date_text FROM portal_invoices WHERE id = ${draft.id}`;
  return confirmedInvoice(saved);
}
