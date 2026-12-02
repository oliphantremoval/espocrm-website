import { randomUUID } from 'node:crypto';
import { after, NextResponse } from 'next/server';
import nodemailer from 'nodemailer';
import { portalDb, uuid } from '@/lib/portal-db';

export const runtime = 'nodejs';

const MAX_REQUEST_BYTES = 12_000;
const MAX_LENGTH = {
  firstName: 80,
  lastName: 80,
  email: 254,
  phone: 40,
  company: 160,
  message: 4000,
} as const;

const HTML_ESCAPES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  "'": '&#39;',
  '"': '&quot;',
};

type Lead = {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  company: string;
  message: string;
};

function asText(value: unknown, limit: number): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text.length > 0 && text.length <= limit ? text : null;
}

function parseLead(value: unknown): Lead | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const body = value as Record<string, unknown>;
  const firstName = asText(body.firstName, MAX_LENGTH.firstName);
  const lastName = asText(body.lastName, MAX_LENGTH.lastName);
  const email = asText(body.email, MAX_LENGTH.email);
  const phone = asText(body.phone, MAX_LENGTH.phone);
  const message = asText(body.message, MAX_LENGTH.message);
  const company = typeof body.company === 'string'
    ? body.company.trim().slice(0, MAX_LENGTH.company)
    : '';

  if (!firstName || !lastName || !email || !phone || !message) return null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  if (phone.replace(/\D/g, '').length < 7) return null;

  return { firstName, lastName, email, phone, company, message };
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>'"]/g, (character) => HTML_ESCAPES[character] ?? character);
}

function hasMailConfig(): boolean {
  return Boolean(
    process.env.SMTP_EMAIL &&
      process.env.SMTP_PASSWORD &&
      process.env.NOTIFICATION_EMAIL,
  );
}

async function sendLeadEmails(lead: Lead): Promise<void> {
  if (!hasMailConfig()) {
    console.error('Website lead email is not configured.');
    return;
  }

  const testPort = process.env.NODE_ENV !== 'production' ? Number(process.env.PORTAL_TEST_SMTP_PORT) : 0;
  const transporter = nodemailer.createTransport(testPort > 0 && testPort < 65536
    ? { host: '127.0.0.1', port: testPort, secure: false, ignoreTLS: true }
    : {
      host: 'smtp.gmail.com',
      port: 587,
      secure: false,
      requireTLS: true,
      auth: { user: process.env.SMTP_EMAIL, pass: process.env.SMTP_PASSWORD },
      connectionTimeout: 10_000,
      socketTimeout: 10_000,
    });

  const safe = {
    firstName: escapeHtml(lead.firstName),
    lastName: escapeHtml(lead.lastName),
    email: escapeHtml(lead.email),
    phone: escapeHtml(lead.phone),
    company: escapeHtml(lead.company || 'Not provided'),
    message: escapeHtml(lead.message).replace(/\n/g, '<br />'),
  };

  try {
    await transporter.sendMail({
      from: process.env.SMTP_EMAIL,
      to: process.env.NOTIFICATION_EMAIL,
      subject: 'New Quote Request - Oliphant Removal',
      html: `<div style="font-family:Arial,sans-serif;padding:20px"><h2>New Quote Request</h2><p><strong>Name:</strong> ${safe.firstName} ${safe.lastName}</p><p><strong>Email:</strong> ${safe.email}</p><p><strong>Phone:</strong> ${safe.phone}</p><p><strong>Address/Company:</strong> ${safe.company}</p><p><strong>Message:</strong><br />${safe.message}</p></div>`,
    });
  } catch {
    console.error('Website lead notification email could not be sent.');
    return;
  }

  try {
    await transporter.sendMail({
      from: process.env.SMTP_EMAIL,
      to: lead.email,
      subject: 'We Received Your Quote Request',
      html: `<div style="font-family:Arial,sans-serif;padding:20px"><h2>Thank You for Contacting Oliphant Removal</h2><p>Hello ${safe.firstName},</p><p>We received your quote request successfully.</p><p>Our team will review it and contact you shortly.</p><hr /><p><strong>Oliphant Removal</strong><br />Professional Tree Removal &amp; Cleanup Services</p></div>`,
    });
  } catch {
    console.error('Website lead confirmation email could not be sent.');
  }
}

export async function POST(request: Request) {
  const declaredLength = Number(request.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_REQUEST_BYTES) {
    return NextResponse.json(
      { success: false, error: 'Request is too large.' },
      { status: 413 },
    );
  }

  let body: unknown;
  try {
    const rawBody = await request.text();
    if (new TextEncoder().encode(rawBody).byteLength > MAX_REQUEST_BYTES) {
      return NextResponse.json(
        { success: false, error: 'Request is too large.' },
        { status: 413 },
      );
    }
    body = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ success: false, error: 'Invalid request.' }, { status: 400 });
  }

  const lead = parseLead(body);
  if (!lead) {
    return NextResponse.json(
      { success: false, error: 'Please provide valid contact information.' },
      { status: 400 },
    );
  }

  const submissionId = request.headers.get('idempotency-key') ?? randomUUID();
  if (!uuid(submissionId)) {
    return NextResponse.json({ success: false, error: 'Invalid request.' }, { status: 400 });
  }
  try {
    const sql = portalDb();
    const [inserted] = await sql`
      INSERT INTO crm_website_leads (id, first_name, last_name, email, phone, company, message)
      VALUES (${submissionId}, ${lead.firstName}, ${lead.lastName}, ${lead.email}, ${lead.phone}, ${lead.company}, ${lead.message})
      ON CONFLICT (id) DO NOTHING
      RETURNING id
    `;
    if (inserted) after(() => sendLeadEmails(lead));
  } catch {
    console.error('Website lead could not be saved to the CRM.');
    return NextResponse.json(
      { success: false, error: 'We could not submit your request. Please call us directly.' },
      { status: 503 },
    );
  }

  return NextResponse.json({ success: true });
}
