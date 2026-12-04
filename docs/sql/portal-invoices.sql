CREATE TABLE IF NOT EXISTS portal_billing_customers (
  id uuid PRIMARY KEY,
  customer_id uuid NOT NULL REFERENCES portal_customers(id),
  email text NOT NULL,
  name text NOT NULL,
  stripe_customer_id text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (customer_id, email)
);

CREATE TABLE IF NOT EXISTS portal_invoices (
  id uuid PRIMARY KEY,
  customer_id uuid NOT NULL REFERENCES portal_customers(id),
  billing_customer_id uuid NOT NULL REFERENCES portal_billing_customers(id),
  description text NOT NULL CHECK (length(description) BETWEEN 1 AND 200),
  amount_cents integer NOT NULL CHECK (amount_cents BETWEEN 100 AND 99999999),
  due_date date NOT NULL,
  status text NOT NULL DEFAULT 'publishing' CHECK (status IN ('publishing','open','paid','void','uncollectible')),
  stripe_invoice_id text UNIQUE,
  stripe_item_id text UNIQUE,
  stripe_number text,
  stripe_hosted_url text,
  stripe_total_cents bigint,
  remaining_cents bigint,
  synced_from timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS portal_invoices_customer_idx ON portal_invoices (customer_id, created_at DESC, id);
