# Oliphant Removal CRM

The custom CRM is at `/crm`, alongside the public website at `/`. It manages customers, leads, estimates, scheduled jobs, and follow-up tasks for tree, junk, snow, and storm cleanup work.

Access requires an owner or invited team account. Without a valid session, `/crm` redirects to `/crm/login`. There is no default password or public registration.

## Primary owner sign-in

Open [Set up or reset owner password](/crm/login?setup=1) and enter the primary owner email. The email contains a single-use link valid for 15 minutes. Choose a username of 3–40 letters, numbers, periods, underscores or hyphens and a password of 15–256 characters. Saving the form signs you in and invalidates older owner sessions and setup links. The same process lets you change either credential from **Settings → Profile**. Changing the profile contact email does not change the recovery address.

The default session uses a browser-session cookie with an eight-hour server limit. **Keep me signed in for 30 days** sets a persistent cookie on this device. Sign out explicitly on shared devices because some browsers restore open sessions. The CRM stores a salted scrypt password hash and protects its session tokens with a server secret. Signing out revokes that device’s token. Invited team members still use **Team sign-in** and customer accounts use `/portal/login`.

### Deployment

Apply `docs/sql/crm-team.sql` and `docs/sql/crm-owner-login.sql` to the CRM Postgres database before deploying. Configure `ORSTORAGE_DATABASE_URL` (or `DATABASE_URL`), `CRM_OWNER_EMAIL`, `CRM_PUBLIC_URL` (the HTTPS site origin), `CRM_SESSION_SECRET` (at least 32 random characters), `SMTP_EMAIL` and `SMTP_PASSWORD` on the server. Preview deployments cannot access this database. Keep secrets out of source control and public environment variables. Password sign-ins and setup requests use shared database rate limits.

When `CRM_OWNER_EMAIL` is absent, the older standalone mode uses `CRM_OWNER_PASSWORD` (20–1,024 characters) and `CRM_SESSION_SECRET`. That mode has a two-hour session and no username or recovery form.

**Older deployments need separate attention.** Existing Vercel preview and deployment URLs keep their old build, including any earlier unrestricted CRM page. Protect or delete those deployments through Vercel; a new commit does not change them. Existing open tabs can also retain their loaded dashboard until refreshed or navigated away.

## Start locally

Use Node.js 24 and install the locked dependencies:

```sh
npm ci --cache /workspace/.cache/npm --no-audit --no-fund
npm run dev -- --hostname 0.0.0.0
```

Provide local test credentials through the process environment before starting the server. Without valid settings, `/crm/login` shows a locked page and rejects sign-in.

After signing in, the dashboard starts with clearly labeled fictional sample records. Choose **Start empty** to clear them before entering your own records.

## Daily workflow

1. Use **New job** to choose an existing customer or add a new one, then capture the request and property details.
2. Add an estimate and update the stage to **Estimate sent** when you have sent it yourself. Changing this status does not send a quote or email.
3. Set the appointment date, arrival time, and crew. Scheduled and in-progress jobs require a date.
4. In **Schedule**, start and complete jobs. Use **Tasks** for follow-up reminders.
5. Update contact and property details under **Customers**. A customer with linked jobs cannot be deleted until those jobs are removed.

Search matches job titles, customers, contact details, addresses, services, and crews. The overview totals reflect the records in this workspace. Completed job value is the estimate total before expenses; it does not record payments received.

## Storage and backups

Records are saved in this browser's local storage for this site address. They survive a normal page reload, but they are not shared with another browser, device, or site address. Clearing browser data or using a temporary browsing session can remove them. Open tabs for the same site receive updates, and conflicting writes are rejected so you can review the latest data.

Use **Export backup** regularly and before clearing the workspace. The JSON file contains customer contact details without encryption; store it privately. **Import backup** validates an exported file and asks before replacing the current workspace. Import replaces records rather than merging them. Files are limited to 5 MB.

Signing out removes the session cookie. It does not encrypt or clear browser-local records, and anyone using the same browser profile can access that stored data through the browser. Use a trusted browser profile for your owner workspace.

This version has owner sign-in but no shared database, separate employee accounts, team sync, automatic notifications, invoice delivery, or payment processing. Shared team use needs server storage and individual access controls in a later implementation.

## Existing website quote form

The public quote form continues to use the existing `/api/lead` endpoint. It is **not connected to the new browser-local CRM**. That endpoint uses EspoCRM and Gmail SMTP through these environment variables:

- `ESPOCRM_URL` and `ESPOCRM_API_KEY`
- `SMTP_EMAIL` and `SMTP_PASSWORD`
- `NOTIFICATION_EMAIL`

Keep credential values in secure environment settings. The existing endpoint catches integration failures and can still return success, so a successful submission response alone does not confirm lead delivery. CRM dashboard actions do not call that endpoint or send email.

## Checks

```sh
npm run lint
npx --no-install tsc --noEmit
node --test tests/*.test.mjs
npm run build
```

The tests use Node.js 24's built-in TypeScript support and require no test dependencies. Model tests cover backup roundtrips, decimal estimates, malformed imports, linked-customer integrity, duplicate IDs, date validation, and unknown-field removal. Authentication tests cover credential configuration, password verification, and session validation, tampering, and expiration.

After building, the cloud environment can also run `python3 tests/crm-access-smoke.py` using its installed Python Playwright and Chromium. It starts isolated local production servers with and without temporary test credentials, verifies HTML and RSC access controls, performs actual browser sign-in/sign-out including Back navigation, checks cookie/cache/CSRF behavior, and stops only its own servers. It does not configure real credentials or contact the live quote endpoint.
