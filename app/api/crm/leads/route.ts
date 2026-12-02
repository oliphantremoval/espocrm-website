import { NextResponse } from "next/server";
import { privateHeaders } from "@/lib/crm-auth";
import { currentCrmActor } from "@/lib/crm-team-auth";
import { portalDb } from "@/lib/portal-db";

export const runtime = "nodejs";

const PAGE_SIZE = 50;
const MAX_SEQUENCE = BigInt("9223372036854775807");

function response(payload: unknown, status = 200) {
  return NextResponse.json(payload, { status, headers: privateHeaders });
}

export async function GET(request: Request) {
  try {
    if (!(await currentCrmActor())) return response({ error: "Sign in to view website leads." }, 401);

    const before = new URL(request.url).searchParams.get("before");
    if (before !== null && (!/^[1-9][0-9]{0,18}$/.test(before) || BigInt(before) > MAX_SEQUENCE)) {
      return response({ error: "Invalid website lead page." }, 400);
    }

    const sql = portalDb();
    const rows = await sql`
      SELECT id, sequence::text AS cursor, first_name, last_name, email, phone, company, message, created_at
      FROM crm_website_leads
      WHERE ${before}::bigint IS NULL OR sequence < ${before}::bigint
      ORDER BY sequence DESC
      LIMIT ${PAGE_SIZE + 1}
    `;
    const page = rows.slice(0, PAGE_SIZE);
    const list = page.map((row) => ({
      id: row.id,
      name: `${row.first_name} ${row.last_name}`,
      email: row.email,
      phone: row.phone,
      company: row.company,
      description: row.message,
      status: "New lead",
      createdAt: new Date(row.created_at).toISOString(),
    }));
    return response({ list, nextCursor: rows.length > PAGE_SIZE ? page[PAGE_SIZE - 1].cursor : null });
  } catch {
    return response({ error: "Website leads could not be loaded. Try again shortly." }, 503);
  }
}
