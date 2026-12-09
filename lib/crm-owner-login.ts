import "server-only";

import { NextResponse } from "next/server";
import { ownerEmailAuthConfig, privateHeaders, sessionCookieName, sessionCookieOptions, singleCookie } from "./crm-auth";
import { rememberedAge, revokeOwnerToken, validOwnerToken } from "./crm-owner-store";
import { allowCrmAttempts, clearTeamSession } from "./crm-team-auth";
import { readSmallBody } from "./portal-auth";

export const setupCookie = process.env.NODE_ENV === "production" ? "__Host-oliphant-crm-setup" : "oliphant-crm-setup";

export async function ownerSetupAllowed() {
  const config = ownerEmailAuthConfig();
  return !!config && validOwnerToken(config, await singleCookie(setupCookie), "setup");
}

export function ownerRedirect(request: Request, path: string) {
  return NextResponse.redirect(new URL(path, request.url), {
    status: 303, headers: { ...privateHeaders, "Referrer-Policy": "no-referrer" },
  });
}

export async function readOwnerForm(request: Request) {
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/x-www-form-urlencoded") return null;
  const body = await readSmallBody(request, 16384).catch(() => null);
  if (!body) return null;
  const form = new URLSearchParams(body);
  const one = (key: string) => form.getAll(key).length === 1 ? form.get(key) : null;
  const username = one("username")?.trim().toLowerCase() ?? "";
  const password = one("password");
  if (!password || password.length > 1024) return null;
  return { username, password, confirmPassword: one("confirmPassword"), remember: one("remember") === "1" };
}

export function allowOwnerAttempt(request: Request, setupEmail?: string) {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "";
  const ip = /^[0-9a-fA-F:.]{1,64}$/.test(forwarded) ? forwarded : "unknown";
  return setupEmail
    ? allowCrmAttempts(`setup-ip\0${ip}`, `setup-email\0${setupEmail}`, 10, 3)
    : allowCrmAttempts(`owner-password-ip\0${ip}`, "owner-password-all", 10, 100);
}

export async function clearOwnerSession(response: NextResponse) {
  const config = ownerEmailAuthConfig();
  const clear = { ...sessionCookieOptions(), maxAge: 0, expires: new Date(0) };
  for (const name of [sessionCookieName(), setupCookie]) {
    response.cookies.set(name, "", clear);
    if (config) {
      await revokeOwnerToken(config, await singleCookie(name)).catch(() => {
        console.error("Could not revoke a CRM owner token.");
      });
    }
  }
}

export async function ownerSignedIn(request: Request, session: string, remember: boolean) {
  const response = ownerRedirect(request, "/crm");
  await clearOwnerSession(response);
  response.cookies.set(sessionCookieName(), session, {
    ...sessionCookieOptions(), ...(remember ? { maxAge: rememberedAge } : {}),
  });
  await clearTeamSession(response);
  return response;
}
