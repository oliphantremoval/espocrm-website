import "server-only";

import { createHmac, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import type { EmailAuthConfig } from "./crm-auth-core";
import { newToken, validToken } from "./portal-auth";
import { portalDb } from "./portal-db";

export const rememberedAge = 30 * 24 * 60 * 60;
const browserSessionAge = 8 * 60 * 60;

function digest(config: EmailAuthConfig, token: string) {
  return createHmac("sha256", config.sessionSecret)
    .update("crm-owner-token-v1\0").update(config.ownerEmail).update("\0").update(token).digest("hex");
}

function derive(password: string, salt: Buffer) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, 32, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

export async function ownerHasPassword(config: EmailAuthConfig) {
  const sql = portalDb();
  const rows = await sql`SELECT 1 FROM crm_owner_logins WHERE owner_email = ${config.ownerEmail} AND password_hash IS NOT NULL`;
  return rows.length === 1;
}

export async function createSetupToken(config: EmailAuthConfig) {
  const sql = portalDb();
  const token = newToken();
  await sql`INSERT INTO crm_owner_logins (owner_email) VALUES (${config.ownerEmail}) ON CONFLICT DO NOTHING`;
  await sql`
    WITH expired AS (DELETE FROM crm_owner_tokens WHERE expires_at <= now())
    INSERT INTO crm_owner_tokens (token_hash, owner_email, purpose, access_version, expires_at)
    SELECT ${digest(config, token)}, owner_email, 'setup', access_version, now() + interval '15 minutes'
    FROM crm_owner_logins WHERE owner_email = ${config.ownerEmail}
  `;
  return token;
}

export async function validOwnerToken(config: EmailAuthConfig, token: string, purpose: "session" | "setup") {
  if (!validToken(token)) return false;
  const sql = portalDb();
  const rows = await sql`
    SELECT 1 FROM crm_owner_tokens AS t JOIN crm_owner_logins AS o USING (owner_email, access_version)
    WHERE t.token_hash = ${digest(config, token)} AND t.owner_email = ${config.ownerEmail}
      AND t.purpose = ${purpose} AND t.expires_at > now()
  `;
  return rows.length === 1;
}

export async function revokeOwnerToken(config: EmailAuthConfig, token: string) {
  if (!validToken(token)) return;
  const sql = portalDb();
  await sql`DELETE FROM crm_owner_tokens WHERE token_hash = ${digest(config, token)} AND owner_email = ${config.ownerEmail}`;
}

export async function saveOwnerLogin(config: EmailAuthConfig, proof: string, username: string, password: string, remember: boolean) {
  if (!await validOwnerToken(config, proof, "setup")) return null;
  const sql = portalDb();
  const salt = randomBytes(16);
  const key = await derive(password, salt);
  const encoded = `scrypt-v1:${salt.toString("hex")}:${key.toString("hex")}`;
  const session = newToken();
  // The version check serializes competing resets. A successful change expires every older
  // session and setup link, including links opened on another device before the change.
  const rows = await sql`
    WITH changed AS (
      UPDATE crm_owner_logins AS o
      SET username = ${username}, password_hash = ${encoded}, access_version = o.access_version + 1
      FROM crm_owner_tokens AS t
      WHERE o.owner_email = ${config.ownerEmail} AND t.owner_email = o.owner_email
        AND o.access_version = t.access_version AND t.purpose = 'setup'
        AND t.token_hash = ${digest(config, proof)} AND t.expires_at > now()
      RETURNING o.owner_email, o.access_version
    )
    INSERT INTO crm_owner_tokens (token_hash, owner_email, purpose, access_version, expires_at)
    SELECT ${digest(config, session)}, owner_email, 'session', access_version,
      now() + make_interval(secs => ${remember ? rememberedAge : browserSessionAge}::int)
    FROM changed RETURNING access_version
  `;
  return rows.length === 1 ? session : null;
}

export async function signInOwner(config: EmailAuthConfig, username: string, password: string, remember: boolean) {
  const sql = portalDb();
  const [owner] = await sql`
    SELECT username, password_hash, access_version FROM crm_owner_logins WHERE owner_email = ${config.ownerEmail}
  `;
  // Do the same password work even if setup is incomplete or the username is incorrect.
  const stored = /^scrypt-v1:([a-f0-9]{32}):([a-f0-9]{64})$/.exec(owner?.password_hash ?? "");
  const key = await derive(password, stored ? Buffer.from(stored[1], "hex") : randomBytes(16));
  const matches = timingSafeEqual(key, stored ? Buffer.from(stored[2], "hex") : Buffer.alloc(32));
  if (!stored || !matches || owner.username !== username) return null;
  const session = newToken();
  const rows = await sql`
    WITH expired AS (DELETE FROM crm_owner_tokens WHERE expires_at <= now())
    INSERT INTO crm_owner_tokens (token_hash, owner_email, purpose, access_version, expires_at)
    SELECT ${digest(config, session)}, owner_email, 'session', access_version,
      now() + make_interval(secs => ${remember ? rememberedAge : browserSessionAge}::int)
    FROM crm_owner_logins WHERE owner_email = ${config.ownerEmail} AND access_version = ${owner.access_version}
    RETURNING access_version
  `;
  return rows.length === 1 ? session : null;
}
