BEGIN;
CREATE TABLE deployment_mode (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 dry_run boolean NOT NULL
);
ALTER TABLE bakeries ADD COLUMN prices jsonb,
 ADD COLUMN lead_days int NOT NULL DEFAULT 0 CHECK(lead_days BETWEEN 0 AND 365),
 ADD COLUMN daily_limit int CHECK(daily_limit>0),
 ADD COLUMN closed_days int[] NOT NULL DEFAULT '{}',
 ADD COLUMN support_number text CHECK(support_number ~ '^[0-9]{7,15}$'),
 ADD COLUMN privacy_url text;
ALTER TABLE orders ALTER COLUMN estimated_price_inr TYPE numeric(12,2),
 ALTER COLUMN advance_amount_inr TYPE numeric(12,2),
 ADD COLUMN fulfillment text,
 ADD COLUMN rating smallint CHECK(rating between 1 and 5),
 ADD COLUMN rated_at timestamptz,
 ADD COLUMN discount_inr numeric(12,2) NOT NULL DEFAULT 0,
 ADD COLUMN offer_id uuid UNIQUE REFERENCES outbound_messages(id),
 ADD COLUMN payment_reference text,
 ADD COLUMN verified_at timestamptz,
 ADD CONSTRAINT payment_once UNIQUE(bakery_id,payment_reference);
CREATE INDEX booking_date ON orders(bakery_id,delivery_date) WHERE status<>'CANCELLED';
ALTER TABLE outbound_messages ADD COLUMN accepted_at timestamptz, ADD COLUMN offer_until date;
CREATE TABLE operators (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),bakery_id uuid NOT NULL REFERENCES bakeries,
 label text NOT NULL, role text NOT NULL CHECK(role IN ('owner','staff')),
 key_hash text UNIQUE NOT NULL,created_at timestamptz NOT NULL DEFAULT now(), revoked_at timestamptz,
 UNIQUE(bakery_id,id)
);
CREATE TABLE activity (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 bakery_id uuid NOT NULL REFERENCES bakeries,operator_id uuid,
 action text NOT NULL,subject uuid,created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(bakery_id,operator_id) REFERENCES operators(bakery_id,id)
);
CREATE INDEX activity_recent ON activity(bakery_id,created_at DESC);
CREATE TABLE consent_events (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 bakery_id uuid NOT NULL REFERENCES bakeries, customer_id uuid NOT NULL,
 source text NOT NULL, wamid text UNIQUE NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(bakery_id,customer_id) REFERENCES customers(bakery_id,id)
);
ALTER TABLE deployment_mode ENABLE ROW LEVEL SECURITY;
ALTER TABLE operators ENABLE ROW LEVEL SECURITY;
ALTER TABLE activity ENABLE ROW LEVEL SECURITY;
ALTER TABLE consent_events ENABLE ROW LEVEL SECURITY;
COMMIT;
