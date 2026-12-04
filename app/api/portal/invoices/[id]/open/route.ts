import { NextResponse } from "next/server";
import { currentSessionHash, portalHeaders } from "@/lib/portal-auth";
import { portalDb, uuid } from "@/lib/portal-db";
import { hostedInvoiceUrl, stripeBillingConfig, stripeClient, syncStripeInvoice } from "@/lib/stripe-invoices";

export const runtime = "nodejs";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const redirect = (destination: string) => NextResponse.redirect(new URL(destination, request.url), { status: 303, headers: portalHeaders });
  try {
    const hash = await currentSessionHash();
    if (!hash) return redirect("/portal/login");
    const { id } = await params;
    const config = stripeBillingConfig();
    if (!uuid(id) || !config) return redirect("/portal?invoice=unavailable");
    const sql = portalDb();
    const [row] = await sql`
      SELECT i.stripe_invoice_id, b.stripe_customer_id
      FROM portal_sessions s JOIN portal_customers c ON c.id = s.customer_id
      JOIN portal_invoices i ON i.customer_id = c.id
      JOIN portal_billing_customers b ON b.id = i.billing_customer_id AND b.email = c.email
      WHERE s.token_hash = ${hash} AND s.revoked_at IS NULL AND s.expires_at > now()
        AND c.enabled AND s.access_version = c.access_version
        AND i.id = ${id} AND i.status IN ('open','paid')
    `;
    if (!row) return redirect("/portal?invoice=unavailable");

    // Stripe refreshes the hosted URL when the invoice is retrieved.
    const startedAt = new Date().toISOString();
    const invoice = await stripeClient(config).invoices.retrieve(row.stripe_invoice_id);
    const customerId = typeof invoice.customer === "string" ? invoice.customer : invoice.customer?.id;
    if (invoice.metadata?.portal_invoice_id !== id || invoice.livemode !== config.livemode ||
      invoice.currency !== "usd" || customerId !== row.stripe_customer_id) return redirect("/portal?invoice=unavailable");
    await syncStripeInvoice(invoice, config.livemode, startedAt);
    const hostedUrl = hostedInvoiceUrl(invoice.hosted_invoice_url);
    if (hostedUrl && (invoice.status === "open" || invoice.status === "paid")) {
      return NextResponse.redirect(hostedUrl, { status: 303, headers: portalHeaders });
    }
  } catch {
    // The portal can show a retry message without exposing Stripe response details.
  }
  return redirect("/portal?invoice=unavailable");
}
