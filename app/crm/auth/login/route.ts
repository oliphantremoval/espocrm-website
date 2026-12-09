import { NextResponse } from "next/server";
import { createSession, SESSION_MAX_AGE_SECONDS, verifyOwnerPassword } from "@/lib/crm-auth-core";
import { isSameOrigin, ownerAuthConfig, privateHeaders, sessionCookieName, sessionCookieOptions } from "@/lib/crm-auth";
import { clearTeamSession } from "@/lib/crm-team-auth";
import { allowOwnerAttempt, ownerRedirect, ownerSignedIn, readOwnerForm } from "@/lib/crm-owner-login";
import { signInOwner } from "@/lib/crm-owner-store";

export const runtime = "nodejs";

const WINDOW_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 5;
// An extra local safeguard, not a durable or distributed Vercel rate limit.
const attempts = new Map<string, { count: number; until: number }>();

function allowAttempt(request: Request): boolean {
  const now = Date.now();
  for (const [key, entry] of attempts) if (entry.until <= now) attempts.delete(key);
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0].trim() ?? "";
  const key = forwarded.length <= 64 && /^[0-9a-fA-F:.]+$/.test(forwarded) ? forwarded : "unknown";
  const current = attempts.get(key);
  if (current && current.count >= MAX_ATTEMPTS) return false;
  if (!current && attempts.size >= 10_000) return false;
  attempts.set(key, { count: (current?.count ?? 0) + 1, until: current?.until ?? now + WINDOW_MS });
  return true;
}

export async function POST(request: Request) {
  const config = ownerAuthConfig();
  if (!config) return new NextResponse("Not found", { status: 404, headers: privateHeaders });
  if (!isSameOrigin(request)) return new NextResponse("Forbidden", { status: 403, headers: privateHeaders });
  if (config.mode === "email") {
    try {
      const form = await readOwnerForm(request);
      if (!form || !/^[a-z0-9._-]{3,40}$/.test(form.username) || form.password.length > 256) {
        return ownerRedirect(request, "/crm/login?error=invalid");
      }
      if (!(await allowOwnerAttempt(request))) return ownerRedirect(request, "/crm/login?error=limited");
      const session = await signInOwner(config.credentials, form.username, form.password, form.remember);
      if (!session) return ownerRedirect(request, "/crm/login?error=invalid");
      return await ownerSignedIn(request, session, form.remember);
    } catch {
      return ownerRedirect(request, "/crm/login?error=unavailable");
    }
  }
  if (!allowAttempt(request)) {
    return new NextResponse("Too many sign-in attempts. Wait 15 minutes before trying again.", {
      status: 429,
      headers: { ...privateHeaders, "Retry-After": "900" },
    });
  }

  try {
    const form = await readOwnerForm(request);
    if (!form || !(await verifyOwnerPassword(form.password, config.credentials))) {
      return NextResponse.redirect(new URL("/crm/login?error=invalid", request.url), { status: 303, headers: privateHeaders });
    }
    const response = NextResponse.redirect(new URL("/crm", request.url), { status: 303, headers: privateHeaders });
    response.cookies.set(sessionCookieName(), createSession(config.credentials), {
      ...sessionCookieOptions(),
      maxAge: SESSION_MAX_AGE_SECONDS,
    });
    await clearTeamSession(response);
    return response;
  } catch {
    return new NextResponse("Sign-in could not be completed. Please try again later.", { status: 503, headers: privateHeaders });
  }
}
