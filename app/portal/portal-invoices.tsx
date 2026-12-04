import { useEffect, useState } from "react";

const invoiceStatuses = {
  open: "Open",
  processing: "Payment processing",
  paid: "Paid",
  void: "Voided",
  uncollectible: "Closed",
} as const;

type InvoiceStatus = keyof typeof invoiceStatuses;
type Invoice = {
  id: string;
  description: string;
  amountCents: number;
  amountRemainingCents: number;
  dueDate: string;
  status: InvoiceStatus;
  number: string | null;
  hostedUrl: string | null;
};

type InvoiceView =
  | { state: "loading" }
  | { state: "error" }
  | { state: "ready"; invoices: Invoice[] };

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

function isInvoice(value: unknown): value is Invoice {
  if (typeof value !== "object" || value === null) return false;
  const invoice = value as Record<string, unknown>;
  return typeof invoice.id === "string"
    && typeof invoice.description === "string"
    && Number.isSafeInteger(invoice.amountCents)
    && Number.isSafeInteger(invoice.amountRemainingCents)
    && typeof invoice.dueDate === "string"
    && typeof invoice.status === "string"
    && Object.hasOwn(invoiceStatuses, invoice.status)
    && (invoice.number === null || typeof invoice.number === "string")
    && (invoice.hostedUrl === null || typeof invoice.hostedUrl === "string");
}

function stripeInvoiceUrl(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.origin !== "https://invoice.stripe.com" && url.origin !== "https://billing.stripe.com") return null;
    return url.username || url.password ? null : url.href;
  } catch {
    return null;
  }
}

function invoiceDate(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T12:00:00`);
  return Number.isNaN(date.getTime()) ? null : date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function InvoiceEntry({ invoice }: { invoice: Invoice }) {
  const awaitingPayment = invoice.status === "open" || invoice.status === "processing";
  const dueDate = awaitingPayment ? invoiceDate(invoice.dueDate) : null;
  const link = stripeInvoiceUrl(invoice.hostedUrl);
  const canPay = invoice.status === "open" && invoice.amountRemainingCents > 0;
  const paid = invoice.status === "paid";

  return <article className="portal-job portal-invoice">
    <div className="portal-job-heading">
      <div className="portal-invoice-title">
        {invoice.number && <p className="portal-service">Invoice {invoice.number}</p>}
        <h3>{invoice.description}</h3>
      </div>
      <span className={`portal-status portal-invoice-status is-${invoice.status}`}>{invoiceStatuses[invoice.status]}</span>
    </div>
    <dl className="portal-invoice-details">
      <div><dt>Invoice total</dt><dd>{usd.format(invoice.amountCents / 100)}</dd></div>
      {awaitingPayment && <div><dt>Balance due</dt><dd>{usd.format(invoice.amountRemainingCents / 100)}</dd></div>}
      {dueDate && <div><dt>Due date</dt><dd><time dateTime={invoice.dueDate}>{dueDate}</time></dd></div>}
    </dl>
    {link && (canPay || paid) && <a
      className={`portal-button ${canPay ? "is-primary" : "is-secondary"}`}
      href={`/api/portal/invoices/${encodeURIComponent(invoice.id)}/open`}
      target="_blank"
      rel="noopener noreferrer"
    >
      {canPay ? "Pay invoice" : "View paid invoice"} <span className="sr-only">(opens in a new tab)</span><span aria-hidden="true">↗</span>
    </a>}
  </article>;
}

export default function PortalInvoices() {
  const [view, setView] = useState<InvoiceView>({ state: "loading" });
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    async function loadInvoices() {
      try {
        const response = await fetch("/api/portal/invoices", { cache: "no-store", signal: controller.signal });
        if (controller.signal.aborted) return;
        if (response.status === 401) {
          window.location.replace("/portal/login");
          return;
        }
        if (!response.ok) throw new Error("Could not load invoices.");
        const data: { invoices?: unknown } | null = await response.json();
        const invoices = data?.invoices;
        if (!Array.isArray(invoices) || !invoices.every(isInvoice)) throw new Error("Invalid invoice response.");
        if (!controller.signal.aborted) setView({ state: "ready", invoices });
      } catch {
        if (!controller.signal.aborted) setView({ state: "error" });
      }
    }
    void loadInvoices();
    return () => controller.abort();
  }, [refresh]);

  function refreshInvoices() {
    setView({ state: "loading" });
    setRefresh((attempt) => attempt + 1);
  }

  return <section className="portal-card" aria-labelledby="invoices-title">
    <div className="portal-card-heading">
      <div><h2 id="invoices-title">Invoices &amp; payments</h2><p>View your balance and pay securely through Stripe.</p></div>
      <button className="portal-button is-quiet" type="button" onClick={refreshInvoices} disabled={view.state === "loading"}>Refresh invoices</button>
    </div>
    {view.state === "loading" && <div className="portal-invoice-message" role="status">Loading your invoices…</div>}
    {view.state === "error" && <div className="portal-invoice-message" role="alert">We couldn’t load your invoices. Refresh to try again.</div>}
    {view.state === "ready" && (view.invoices.length
      ? view.invoices.map((invoice) => <InvoiceEntry key={invoice.id} invoice={invoice} />)
      : <div className="portal-invoice-message">Your invoices will appear here when Oliphant Removal shares them.</div>)}
  </section>;
}
