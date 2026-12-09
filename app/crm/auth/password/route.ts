import { NextResponse } from "next/server";
import { isSameOrigin, ownerEmailAuthConfig, privateHeaders, sessionCookieOptions, singleCookie } from "@/lib/crm-auth";
import { ownerRedirect, ownerSignedIn, readOwnerForm, setupCookie } from "@/lib/crm-owner-login";
import { saveOwnerLogin, validOwnerToken } from "@/lib/crm-owner-store";

export const runtime = "nodejs";
const invalid = "/crm/login?setup=1&error=link";

// Email scanners can follow the link safely. Only submitting the new credentials consumes it.
export async function GET(request: Request) {
  const tokens = new URL(request.url).searchParams.getAll("token");
  const config = ownerEmailAuthConfig();
  try {
    if (!config || tokens.length !== 1 || !(await validOwnerToken(config, tokens[0], "setup"))) {
      return ownerRedirect(request, invalid);
    }
    const response = ownerRedirect(request, "/crm/login/setup");
    response.cookies.set(setupCookie, tokens[0], { ...sessionCookieOptions(), sameSite: "lax", maxAge: 900 });
    return response;
  } catch {
    return ownerRedirect(request, "/crm/login?setup=1&error=unavailable");
  }
}

export async function POST(request: Request) {
  if (!isSameOrigin(request)) return new NextResponse("Forbidden", { status: 403, headers: privateHeaders });
  const config = ownerEmailAuthConfig();
  const proof = await singleCookie(setupCookie);
  if (!config || !proof) return ownerRedirect(request, invalid);
  try {
    const form = await readOwnerForm(request);
    if (!form || !/^[a-z0-9._-]{3,40}$/.test(form.username) || form.password.trim().length < 15 || form.password.length > 256) {
      return ownerRedirect(request, "/crm/login/setup?error=details");
    }
    if (form.password !== form.confirmPassword) return ownerRedirect(request, "/crm/login/setup?error=mismatch");
    const session = await saveOwnerLogin(config, proof, form.username, form.password, form.remember);
    return session ? await ownerSignedIn(request, session, form.remember) : ownerRedirect(request, invalid);
  } catch {
    return ownerRedirect(request, "/crm/login/setup?error=unavailable");
  }
}
