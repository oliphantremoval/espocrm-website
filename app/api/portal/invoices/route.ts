import { NextResponse } from "next/server";
import { currentSessionHash, portalHeaders } from "@/lib/portal-auth";
import { portalDb } from "@/lib/portal-db";
import { portalInvoice, stripeBillingConfig } from "@/lib/stripe-invoices";

export const runtime = "nodejs";

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: portalHeaders });
}

export async function GET() {
  try {
    const hash = await currentSessionHash();
    if (!hash) return json({ error: "Sign in to view your invoices." }, 401);
    const sql = portalDb();
    const rows = await sql`
      WITH signed_in AS (
        SELECT c.id, c.email
        FROM portal_sessions s JOIN portal_customers c ON c.id = s.customer_id
        WHERE s.token_hash = ${hash} AND s.revoked_at IS NULL AND s.expires_at > now()
          AND c.enabled AND s.access_version = c.access_version
      )
      SELECT i.*, i.due_date::text AS due_date_text
      FROM signed_in c
      LEFT JOIN LATERAL (
        SELECT i.* FROM portal_invoices i JOIN portal_billing_customers b ON b.id = i.billing_customer_id
        WHERE i.customer_id = c.id AND b.email = c.email AND i.status <> 'publishing'
        ORDER BY i.created_at DESC, i.id DESC LIMIT 500
      ) i ON true
    `;
    if (!rows.length) return json({ error: "Sign in to view your invoices." }, 401);
    const ready = Boolean(stripeBillingConfig());
    const invoices = rows.filter((row) => row.id !== null).map((row) => {
      const invoice = portalInvoice(row);
      return { ...invoice, hostedUrl: ready ? invoice.hostedUrl : null };
    });
    return json({ invoices });
  } catch {
    return json({ error: "Your invoices could not be loaded. Try again shortly." }, 503);
  }
}
