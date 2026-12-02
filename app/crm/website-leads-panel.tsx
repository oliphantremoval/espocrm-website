"use client";

import { useEffect, useState } from "react";

export type WebsiteLead = {
  id: string;
  name: string;
  email: string;
  phone: string;
  company: string;
  description: string;
  status: string;
  createdAt: string;
};

type WebsiteLeadsPanelProps = {
  onCreateLead: (lead: WebsiteLead) => Promise<void>;
};

type InboxState = {
  error: string;
  leads: WebsiteLead[];
  loading: boolean;
  nextCursor: string | null;
};

const initialState: InboxState = { error: "", leads: [], loading: true, nextCursor: null };

function receivedAt(value: string): string {
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })
    : "Recently received";
}

function isLead(value: unknown): value is WebsiteLead {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const lead = value as Record<string, unknown>;
  return ["id", "name", "email", "phone", "company", "description", "status", "createdAt"].every((key) => typeof lead[key] === "string");
}

export default function WebsiteLeadsPanel({ onCreateLead }: WebsiteLeadsPanelProps) {
  const [state, setState] = useState<InboxState>(initialState);
  const [page, setPage] = useState({ before: null as string | null });

  useEffect(() => {
    const controller = new AbortController();
    const { before } = page;
    async function load() {
      setState((previous) => ({ ...previous, loading: true, error: "" }));
      try {
        const search = before === null ? "" : `?${new URLSearchParams({ before })}`;
        const result = await fetch(`/api/crm/leads${search}`, { cache: "no-store", signal: controller.signal });
        const body: unknown = await result.json().catch(() => null);
        if (!result.ok || !body || typeof body !== "object") {
          const message = body && typeof body === "object" && "error" in body && typeof body.error === "string" ? body.error : "";
          throw new Error(message || "Website leads could not be loaded right now.");
        }
        const payload = body as { list?: unknown; nextCursor?: unknown };
        if (!Array.isArray(payload.list)) throw new Error("Website leads could not be loaded right now.");
        const leads = payload.list.filter(isLead);
        const nextCursor = typeof payload.nextCursor === "string" ? payload.nextCursor : null;
        if (!controller.signal.aborted) {
          setState((previous) => ({ error: "", leads: before ? [...previous.leads, ...leads] : leads, loading: false, nextCursor }));
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          setState((previous) => ({ ...previous, error: error instanceof Error ? error.message : "Website leads could not be loaded right now.", loading: false }));
        }
      }
    }
    void load();
    return () => controller.abort();
  }, [page]);

  return <section className="crm-panel crm-website-leads">
    <div className="crm-panel-heading">
      <div><h2>Website lead inbox</h2><p>Quote requests from oliphantremoval.com appear here automatically.</p></div>
      <button type="button" className="crm-button is-secondary" onClick={() => setPage({ before: null })} disabled={state.loading}>Refresh</button>
    </div>
    {state.error && <div className="crm-error crm-website-leads-error" role="alert">{state.error}</div>}
    {state.loading && <p className="crm-website-leads-message" role="status">Loading website leads…</p>}
    {!state.error && !state.loading && state.leads.length === 0 && <p className="crm-website-leads-message">No website quote requests have arrived yet.</p>}
    {state.leads.length > 0 && <div className="crm-website-lead-list">
      {state.leads.map((lead) => <article className="crm-website-lead" key={lead.id}>
        <div className="crm-website-lead-heading"><div><strong>{lead.name}</strong><span>{lead.company || lead.status}</span></div><time dateTime={lead.createdAt}>{receivedAt(lead.createdAt)}</time></div>
        <div className="crm-website-lead-contact">{lead.email && <a href={`mailto:${lead.email}`}>{lead.email}</a>}{lead.phone && <a href={`tel:${lead.phone}`}>{lead.phone}</a>}</div>
        {lead.description && <p>{lead.description}</p>}
        <div className="crm-website-lead-actions"><span className="crm-badge stage-new-lead"><span />{lead.status}</span><button type="button" className="crm-button is-small is-secondary" onClick={() => void onCreateLead(lead)}>Add to CRM</button></div>
      </article>)}
      {state.nextCursor && <button type="button" className="crm-button is-secondary" disabled={state.loading} onClick={() => setPage({ before: state.nextCursor })}>Load older requests</button>}
    </div>}
  </section>;
}
