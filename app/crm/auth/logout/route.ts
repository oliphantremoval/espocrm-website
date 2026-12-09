import { NextResponse } from "next/server";
import { isSameOrigin, privateHeaders } from "@/lib/crm-auth";
import { clearOwnerSession } from "@/lib/crm-owner-login";
import { clearTeamSession } from "@/lib/crm-team-auth";

export async function POST(request: Request) {
  if (!isSameOrigin(request)) return new NextResponse("Forbidden", { status: 403, headers: privateHeaders });
  const response = NextResponse.redirect(new URL("/crm/login", request.url), { status: 303, headers: privateHeaders });
  await clearOwnerSession(response);
  await clearTeamSession(response);
  return response;
}
