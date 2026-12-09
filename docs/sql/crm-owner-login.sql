-- Apply after crm-team.sql. No credentials or initial passwords are seeded.
CREATE TABLE IF NOT EXISTS crm_owner_logins (
  owner_email text PRIMARY KEY,
  username text CHECK (username ~ '^[a-z0-9._-]{3,40}$'),
  password_hash text,
  access_version integer NOT NULL DEFAULT 0,
  CHECK ((username IS NULL) = (password_hash IS NULL))
);

CREATE TABLE IF NOT EXISTS crm_owner_tokens (
  token_hash text PRIMARY KEY,
  owner_email text NOT NULL REFERENCES crm_owner_logins (owner_email) ON DELETE CASCADE,
  purpose text NOT NULL CHECK (purpose IN ('setup', 'session')),
  access_version integer NOT NULL,
  expires_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS crm_owner_tokens_expires_idx ON crm_owner_tokens (expires_at);
