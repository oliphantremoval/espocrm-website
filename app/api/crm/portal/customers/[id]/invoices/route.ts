import { NextResponse } from "next/server";
import { isSameOrigin, privateHeaders } from "@/lib/crm-auth";
import { currentCrmActor } from "@/lib/crm-team-auth";
import { readSmallBody } from "@/lib/portal-auth";
import { portalDb, uuid } from "@/lib/portal-db";
import { InvoiceActionError, parseInvoice, portalInvoice, publishInvoice, stripeBillingConfig } from "@/lib/stripe-invoices";

export const runtime = "nodejs";
type Context = { params: Promise<{ id: string }> };

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: privateHeaders });
}

export async function GET(_request: Request, { params }: Context) {
  try {
    const actor = await currentCrmActor();
    if (!actor) return json({ error: "Sign in to view invoices." }, 401);
    const { id } = await params;
    if (!uuid(id)) return json({ error: "Customer not found." }, 404);
    const sql = portalDb();
    const [customer] = await sql`SELECT enabled FROM portal_customers WHERE id = ${id}`;
    if (!customer) return json({ error: "Customer not found." }, 404);
    const rows = await sql`
      SELECT *, due_date::text AS due_date_text
      FROM portal_invoices WHERE customer_id = ${id}
      ORDER BY created_at DESC, id DESC LIMIT 500
    `;
    return json({
      invoices: rows.map(portalInvoice),
      canPublish: actor.role !== "manager",
      paymentsReady: Boolean(stripeBillingConfig()),
    });
  } catch {
    return json({ error: "Invoices could not be loaded. Try again shortly." }, 503);
  }
}

export async function POST(request: Request, { params }: Context) {
  if (!isSameOrigin(request)) return json({ error: "Open the CRM to publish an invoice." }, 403);
  try {
    const actor = await currentCrmActor();
    if (!actor) return json({ error: "Sign in to publish invoices." }, 401);
    if (actor.role === "manager") return json({ error: "Only owners can publish invoices." }, 403);
    const config = stripeBillingConfig();
    if (!config) return json({ error: "Stripe payments are not connected yet." }, 503);
    const { id } = await params;
    if (!uuid(id)) return json({ error: "Customer not found." }, 404);
    let draft: ReturnType<typeof parseInvoice>;
    try {
      draft = parseInvoice(JSON.parse(await readSmallBody(request, 4096)));
    } catch {
      return json({ error: "Enter a description, a due date, and an amount between $1.00 and $999,999.99." }, 400);
    }
    return json({ invoice: await publishInvoice(id, draft, config) }, 201);
  } catch (error) {
    if (error instanceof InvoiceActionError) return json({ error: error.message }, error.status);
    console.error("Stripe invoice publishing could not be confirmed.");
    return json({ error: "Invoice publishing could not be confirmed. Refresh the list before retrying." }, 503);
  }
}
