import Image from "next/image";
import Link from "next/link";
import "./login.css";

const headings = {
  owner: "Owner sign-in",
  legacy: "Owner sign-in",
  email: "Team sign-in",
  setup: "Set up or reset owner password",
  credentials: "Choose your sign-in details",
  locked: "Owner access is locked",
};

type LoginMode = keyof typeof headings;
type CrmLoginFormProps = {
  mode: LoginMode;
  emailEnabled?: boolean;
  emailSent?: boolean;
  errorCode?: string;
};

function errorMessage(code?: string) {
  switch (code) {
    case "limited": return "Too many sign-in attempts. Please wait, then try again.";
    case "invalid": return "Your sign-in details were not recognized. Please try again.";
    case "link": return "That link is invalid or has expired. Please request a new one.";
    case "email": return "We could not send an email. Please try again in a moment.";
    case "unavailable": return "Owner sign-in is temporarily unavailable. Please try again in a moment.";
    case "details": return "Check the username and password requirements below and try again.";
    case "mismatch": return "The passwords did not match. Please enter them again.";
  }
}

function EmailForm({ setup, sent }: { setup: boolean; sent: boolean }) {
  return (
    <form action="/crm/auth/request-link" method="post" className="owner-login-form">
      {setup && <input type="hidden" name="purpose" value="setup" />}
      {sent && (
        <p className="owner-login-success" role="status">
          {setup
            ? "If this is the primary owner email, check your inbox for a link to choose your username and password."
            : "If this address has CRM access, check your inbox for a secure sign-in link."}
        </p>
      )}
      <label htmlFor="crm-email">{setup ? "Owner email address" : "Email address"}</label>
      <input
        id="crm-email"
        name="email"
        type="email"
        required
        maxLength={254}
        autoComplete="email"
        inputMode="email"
      />
      <button type="submit">{setup ? "Email me a setup link" : "Email me a sign-in link"}</button>
    </form>
  );
}

function PasswordForm({ mode, error }: { mode: "owner" | "credentials" | "legacy"; error?: string }) {
  const setup = mode === "credentials";
  const legacy = mode === "legacy";
  return (
    <form action={setup ? "/crm/auth/password" : "/crm/auth/login"} method="post" className="owner-login-form">
      {!legacy && (
        <>
          <label htmlFor="crm-username">Username</label>
          <input
            id="crm-username"
            name="username"
            type="text"
            required
            minLength={3}
            maxLength={40}
            pattern={setup ? "[A-Za-z0-9._\\-]{3,40}" : undefined}
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            aria-describedby={setup ? "username-hint" : undefined}
            aria-invalid={error === "invalid" || undefined}
          />
          {setup && <p id="username-hint">Use 3–40 letters, numbers, periods, underscores or hyphens.</p>}
        </>
      )}
      <label htmlFor="crm-password">{setup ? "New password" : "Password"}</label>
      <input
        id="crm-password"
        name="password"
        type="password"
        required
        minLength={legacy ? 20 : 15}
        maxLength={legacy ? 1024 : 256}
        autoComplete={setup ? "new-password" : "current-password"}
        aria-describedby={setup ? "password-hint" : undefined}
        aria-invalid={error === "invalid" || error === "mismatch" || undefined}
      />
      {setup && (
        <>
          <p id="password-hint">Use 15–256 characters. A few unrelated words work well.</p>
          <label htmlFor="crm-confirm">Confirm password</label>
          <input
            id="crm-confirm"
            name="confirmPassword"
            type="password"
            required
            minLength={15}
            maxLength={256}
            autoComplete="new-password"
            aria-invalid={error === "mismatch" || undefined}
          />
        </>
      )}
      {!legacy && (
        <label className="owner-login-remember">
          <input type="checkbox" name="remember" value="1" />
          Keep me signed in for 30 days
        </label>
      )}
      <button type="submit">
        {setup ? "Save and sign in" : "Sign in"}
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
          <path d="M5 12h14m-5-5 5 5-5 5" />
        </svg>
      </button>
    </form>
  );
}

export default function CrmLoginForm({ mode, emailEnabled, errorCode, emailSent }: CrmLoginFormProps) {
  const error = errorMessage(errorCode);
  const signIn = mode === "legacy" || mode === "owner";

  return (
    <main className="owner-login">
      <section className="owner-login-card" aria-labelledby="owner-login-title">
        <div className="owner-login-brand">
          <Image src="/logo.png" alt="Oliphant Removal" width={76} height={76} priority />
          <div>
            <strong>OLIPHANT</strong>
            <span>REMOVAL</span>
          </div>
        </div>

        <div className="owner-login-content">
          <p className="owner-login-eyebrow">
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
              <rect x="5" y="10" width="14" height="11" rx="2" />
              <path d="M8 10V7a4 4 0 0 1 8 0v3M12 14v3" />
            </svg>
            PRIVATE WORKSPACE
          </p>
          <h1 id="owner-login-title">{headings[mode]}</h1>
          {mode === "setup" && <p className="owner-login-intro">Enter the primary owner email to get a secure link to choose your username and password.</p>}
          {mode === "email" && <p className="owner-login-intro">Enter the email address on your team invitation to receive a secure sign-in link.</p>}
          {mode === "locked" && <p className="owner-login-intro">This deployment needs its CRM login settings before sign-in is available.</p>}
          {error && <p id="owner-login-error" className="owner-login-error" role="alert">{error}</p>}
          {(mode === "email" || mode === "setup") && (
            <EmailForm setup={mode === "setup"} sent={Boolean(emailSent && !error)} />
          )}
          {(signIn || mode === "credentials") && <PasswordForm mode={mode} error={errorCode} />}
          {mode === "locked" && <div className="owner-login-setup">
            <p>In your Vercel project, add these environment variables for <strong>Production</strong>:</p>
            <dl>
              <dt><code>CRM_OWNER_EMAIL</code></dt>
              <dd>Your owner email address for secure email sign-in.</dd>
              <dt><code>CRM_PUBLIC_URL</code></dt>
              <dd>The public site address, such as https://oliphantremoval.com.</dd>
              <dt><code>CRM_SESSION_SECRET</code></dt>
              <dd>A private, random value of at least 32 characters.</dd>
            </dl>
            <p>Or use the existing password sign-in option:</p>
            <dl>
              <dt><code>CRM_OWNER_PASSWORD</code></dt>
              <dd>Your private password, at least 20 characters.</dd>
            </dl>
            <p>Save the settings and redeploy, then return here. Settings saved in Codex do not automatically transfer to Vercel.</p>
            <a href="https://vercel.com/dashboard" className="owner-login-setup-link">Open Vercel dashboard</a>
            <p className="owner-login-setup-note">Keep these values private. There is no default password.</p>
          </div>}

          {mode !== "locked" && (
            <nav className="owner-login-access" aria-label="Other sign-in options">
              {mode === "owner" && <Link href="/crm/login?setup=1">Set up or reset owner password</Link>}
              {signIn && emailEnabled && <Link href="/crm/login?email=1">Team sign-in</Link>}
              {!signIn && <Link href="/crm/login">Back to owner sign-in</Link>}
            </nav>
          )}
        </div>

        <div className="owner-login-footer">
          <Link href="/">Back to website</Link>
          <span>Oliphant Removal</span>
        </div>
      </section>
    </main>
  );
}
