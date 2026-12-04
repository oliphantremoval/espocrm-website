"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { money } from "./model";

type InvoiceDraft = {
  id: string;
  description: string;
  amountCents: number;
  dueDate: string;
};

type Invoice = InvoiceDraft & {
  amountRemainingCents: number;
  status: "publishing" | "open" | "processing" | "paid" | "void" | "uncollectible";
  number: string | null;
  hostedUrl: string | null;
};

type InvoiceList = {
  invoices: Invoice[];
  canPublish: boolean;
  paymentsReady: boolean;
};

const invoiceStatuses: Record<Invoice["status"], { label: string; style: string }> = {
  publishing: { label: "Publishing incomplete", style: "stage-estimate-sent" },
  open: { label: "Awaiting payment", style: "stage-new-lead" },
  processing: { label: "Payment processing", style: "stage-estimate-sent" },
  paid: { label: "Paid", style: "stage-in-progress" },
  void: { label: "Void", style: "stage-completed" },
  uncollectible: { label: "Uncollectible", style: "stage-lost" },
};

const dateFormat = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });

type Props = {
  customerId: string;
  customerName: string;
  enabled: boolean;
  invoiceDueDays: number;
  request: <T>(url: string, options?: RequestInit) => Promise<T>;
};

export default function PortalInvoicesPanel({ customerId, customerName, enabled, invoiceDueDays, request }: Props) {
  const [result, setResult] = useState<InvoiceList | null>(null);
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [savingId, setSavingId] = useState("");
  const [loadError, setLoadError] = useState("");
  const [publishError, setPublishError] = useState("");
  const [notice, setNotice] = useState("");
  const [invoiceClock] = useState(() => Date.now());
  const attempt = useRef<{ fingerprint: string; id: string } | null>(null);
  const endpoint = `/api/crm/portal/customers/${encodeURIComponent(customerId)}/invoices`;
  const canPublish = enabled && result?.canPublish && result.paymentsReady;
  const today = new Date(invoiceClock).toISOString().slice(0, 10);
  const invoiceDueDate = new Date(invoiceClock + invoiceDueDays * 86_400_000).toISOString().slice(0, 10);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const payload = await request<InvoiceList>(endpoint, { signal: controller.signal });
        if (!Array.isArray(payload.invoices)) throw new Error("Invoices could not be loaded.");
        if (controller.signal.aborted) return;
        setResult(payload);
        setLoadError("");
      } catch (error) {
        if (!controller.signal.aborted) setLoadError(error instanceof Error ? error.message : "Invoices could not be loaded.");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [enabled, endpoint, refresh, request]);

  function refreshInvoices() {
    setLoading(true);
    setRefresh((count) => count + 1);
  }

  async function publish(draft: InvoiceDraft): Promise<boolean> {
    setSavingId(draft.id);
    setPublishError("");
    setNotice("");
    try {
      const { invoice } = await request<{ invoice: Invoice }>(endpoint, {
        method: "POST",
        body: JSON.stringify(draft),
      });
      setResult((current) => {
        if (!current) return current;
        const invoices = current.invoices.some((entry) => entry.id === invoice.id)
          ? current.invoices.map((entry) => entry.id === invoice.id ? invoice : entry)
          : [invoice, ...current.invoices];
        return { ...current, invoices };
      });
      setNotice(`Invoice published to ${customerName}’s portal.`);
      return true;
    } catch (error) {
      setPublishError(error instanceof Error ? error.message : "The invoice could not be published.");
      refreshInvoices();
      return false;
    } finally {
      setSavingId("");
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canPublish || loading || savingId) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const description = String(fields.get("description") ?? "").trim();
    const amount = String(fields.get("amount") ?? "");
    const dueDate = String(fields.get("dueDate") ?? "");
    const amountCents = Math.round(Number(amount) * 100);
    if (!description || !/^[0-9]+(?:\.[0-9]{1,2})?$/.test(amount) || amountCents < 100 || amountCents > 99999999 || !dueDate) {
      setPublishError("Enter a description, an amount between $1.00 and $999,999.99, and a due date.");
      return;
    }

    const details = { description, amountCents, dueDate };
    const fingerprint = JSON.stringify(details);
    if (attempt.current?.fingerprint !== fingerprint) attempt.current = { fingerprint, id: crypto.randomUUID() };
    if (await publish({ id: attempt.current.id, ...details })) {
      attempt.current = null;
      form.reset();
    }
  }

  return <section className="crm-panel" aria-labelledby="portal-invoices-heading">
    <div className="crm-panel-heading">
      <div><h2 id="portal-invoices-heading">Invoices</h2><p>Billing for {customerName}</p></div>
      <button className="crm-button is-secondary" type="button" onClick={refreshInvoices} disabled={loading || Boolean(savingId)}>Refresh invoices</button>
    </div>
    {loadError && <p className="crm-error" role="alert" style={{ margin: "16px 22px" }}>{loadError}</p>}
    {publishError && <p className="crm-error" role="alert" style={{ margin: "16px 22px" }}>{publishError}</p>}
    {notice && <p className="crm-success" role="status">{notice}</p>}
    {!result && loading && <p className="crm-muted" role="status" style={{ padding: "16px 22px" }}>Loading invoices…</p>}
    {result && (result.invoices.length ? <div className="crm-table-wrap">
      <table className="crm-table">
        <thead><tr><th scope="col">Invoice</th><th scope="col">Status</th><th scope="col">Total</th><th scope="col">Balance</th><th scope="col">Due date</th><th scope="col">Actions</th></tr></thead>
        <tbody>{result.invoices.map((invoice) => {
          const status = invoiceStatuses[invoice.status];
          return <tr key={invoice.id}>
            <td style={{ whiteSpace: "normal", minWidth: 150 }}><strong>{invoice.description}</strong>{invoice.number && <><br /><span className="crm-muted">{invoice.number}</span></>}</td>
            <td><span className={`crm-badge ${status.style}`}>{status.label}</span></td>
            <td>{money(invoice.amountCents / 100)}</td>
            <td>{money(invoice.amountRemainingCents / 100)}</td>
            <td><time dateTime={invoice.dueDate}>{dateFormat.format(new Date(`${invoice.dueDate}T00:00:00Z`))}</time></td>
            <td>{invoice.status === "publishing" && canPublish && <button type="button" className="crm-button is-small is-secondary" onClick={() => void publish({
              id: invoice.id, description: invoice.description, amountCents: invoice.amountCents, dueDate: invoice.dueDate,
            })} disabled={loading || Boolean(savingId)} aria-label={`Retry publishing ${invoice.description}`}>{savingId === invoice.id ? "Publishing…" : "Retry publishing"}</button>}
              {invoice.hostedUrl && <a className="crm-button is-small is-secondary" href={invoice.hostedUrl} target="_blank" rel="noreferrer" aria-label={`Open Stripe invoice for ${invoice.description}`}>View in Stripe</a>}</td>
          </tr>;
        })}</tbody>
      </table>
    </div> : <p className="crm-muted" style={{ padding: "16px 22px" }}>No invoices for this customer yet.</p>)}
    {result && !result.paymentsReady && <p className="crm-settings-note" style={{ marginTop: 16 }}>Invoice publishing is available after Stripe setup is complete.</p>}
    {result?.paymentsReady && !enabled && result.canPublish && <p className="crm-settings-note" style={{ marginTop: 16 }}>Enable customer portal access to publish an invoice.</p>}
    {canPublish && <>
      <div className="crm-toolbar"><div><h3>New invoice</h3><p className="crm-muted">Publishing makes the invoice visible in {customerName}’s portal.</p></div></div>
      <form onSubmit={submit}>
        <div className="crm-form-grid">
          <label className="crm-field crm-field-wide"><span>Invoice description</span><input name="description" required maxLength={200} placeholder="Tree removal at 123 Main Street" disabled={Boolean(savingId)} /></label>
          <label className="crm-field"><span>Amount (USD)</span><input name="amount" type="number" required min="1" max="999999.99" step="0.01" inputMode="decimal" placeholder="0.00" disabled={Boolean(savingId)} /></label>
          <label className="crm-field"><span>Due date</span><input name="dueDate" type="date" required min={today} defaultValue={invoiceDueDate} disabled={Boolean(savingId)} /></label>
        </div>
        <div className="crm-settings-actions"><button type="submit" className="crm-button is-primary" disabled={loading || Boolean(savingId)}>{savingId ? "Publishing…" : "Publish invoice"}</button></div>
      </form>
    </>}
  </section>;
}
