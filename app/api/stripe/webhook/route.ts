import { NextResponse } from "next/server";
import type Stripe from "stripe";
import { readSmallBody } from "@/lib/portal-auth";
import { portalDb } from "@/lib/portal-db";
import { invoiceEvents, stripeBillingConfig, stripeClient, syncStripeInvoice } from "@/lib/stripe-invoices";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const config = stripeBillingConfig();
  if (!config) return new NextResponse("Billing unavailable", { status: 503 });
  const signature = request.headers.get("stripe-signature");
  if (!signature) return new NextResponse("Invalid signature", { status: 400 });
  const stripe = stripeClient(config);
  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(await readSmallBody(request, 1_000_000), signature, config.webhookSecret);
  } catch {
    return new NextResponse("Invalid signature", { status: 400 });
  }
  if (event.livemode !== config.livemode || !invoiceEvents.some((type) => type === event.type)) {
    return NextResponse.json({ received: true });
  }
  const invoice = event.data.object as Stripe.Invoice;
  if (invoice.object !== "invoice" || !/^in_[a-zA-Z0-9]+$/.test(invoice.id)) return new NextResponse("Invalid event", { status: 400 });
  try {
    const sql = portalDb();
    const [tracked] = await sql`SELECT id FROM portal_invoices WHERE stripe_invoice_id = ${invoice.id}`;
    if (tracked) {
      const startedAt = new Date().toISOString();
      await syncStripeInvoice(await stripe.invoices.retrieve(invoice.id), config.livemode, startedAt);
    }
    return NextResponse.json({ received: true });
  } catch {
    console.error("Stripe invoice status could not be updated.");
    return new NextResponse("Retry later", { status: 503 });
  }
}
