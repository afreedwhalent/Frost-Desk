BEGIN;
CREATE TABLE bakeries (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL CHECK(length(name) BETWEEN 1 AND 80),
 phone_number_id text UNIQUE NOT NULL CHECK(phone_number_id ~ '^[0-9]+$'),
 baker_group_number text NOT NULL CHECK(baker_group_number ~ '^[0-9]{7,15}$'),
 upi_id text NOT NULL CHECK(upi_id ~ '^[a-zA-Z0-9._-]+@[a-zA-Z0-9.-]+$'),
 google_review_url text NOT NULL CHECK(google_review_url LIKE 'https://%'),
 private_feedback_url text NOT NULL CHECK(private_feedback_url LIKE 'https://%'),
 timezone text NOT NULL DEFAULT 'Asia/Kolkata', is_active boolean NOT NULL DEFAULT true,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE customers (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bakery_id uuid NOT NULL REFERENCES bakeries,
 wa_phone text, bsuid text, name text, last_inbound_at timestamptz,
 marketing_opt_in boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now(),
 CHECK(wa_phone IS NOT NULL OR bsuid IS NOT NULL),
 UNIQUE(bakery_id,wa_phone), UNIQUE(bakery_id,bsuid), UNIQUE(bakery_id,id)
);
CREATE TABLE conversations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bakery_id uuid NOT NULL REFERENCES bakeries,
 customer_id uuid NOT NULL, state text NOT NULL DEFAULT 'IDLE' CHECK(state IN
 ('IDLE','AWAITING_OCCASION','AWAITING_FLAVOR','AWAITING_WEIGHT','AWAITING_EGGLESS','AWAITING_DATE','AWAITING_INSCRIPTION','AWAITING_PHOTO','AWAITING_CONFIRMATION')),
 draft_order jsonb NOT NULL DEFAULT '{}', updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(bakery_id,customer_id), FOREIGN KEY(bakery_id,customer_id) REFERENCES customers(bakery_id,id)
);
CREATE TABLE orders (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bakery_id uuid NOT NULL REFERENCES bakeries,
 customer_id uuid NOT NULL, occasion text NOT NULL, occasion_date date NOT NULL, flavor text NOT NULL,
 weight_kg numeric(5,2) NOT NULL CHECK(weight_kg>0), is_eggless boolean NOT NULL,
 delivery_date date NOT NULL, delivery_slot text NOT NULL, inscription text, reference_photo_url text,
 estimated_price_inr int NOT NULL CHECK(estimated_price_inr>0), advance_amount_inr int NOT NULL,
 status text NOT NULL DEFAULT 'PENDING_ADVANCE' CHECK(status IN ('PENDING_ADVANCE','CONFIRMED','DELIVERED','CANCELLED')),
 delivered_at timestamptz, review_sent_at timestamptz, reminder_sent_for_year int,
 created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(bakery_id,customer_id) REFERENCES customers(bakery_id,id), UNIQUE(bakery_id,customer_id,id)
);
CREATE INDEX order_list ON orders(bakery_id,status,created_at DESC);
CREATE INDEX review_due ON orders(delivered_at) WHERE status='DELIVERED' AND review_sent_at IS NULL;
CREATE INDEX occasion_due ON orders((extract(month from occasion_date)),(extract(day from occasion_date))) WHERE status='DELIVERED';
CREATE TABLE webhook_events (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bakery_id uuid NOT NULL REFERENCES bakeries,
 wamid text UNIQUE, event_type text NOT NULL CHECK(event_type IN ('message','status')),
 status_key text, processed_at timestamptz DEFAULT now(), UNIQUE(bakery_id,status_key),
 CHECK((event_type='message' AND wamid IS NOT NULL) OR (event_type='status' AND status_key IS NOT NULL))
);
CREATE TABLE outbound_messages (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bakery_id uuid NOT NULL REFERENCES bakeries,
 customer_id uuid NOT NULL, order_id uuid, idempotency_key text UNIQUE NOT NULL,
 message_type text NOT NULL CHECK(message_type IN ('service','utility','marketing')),
 template_name text, wamid text, status text NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','SENT','FAILED')),
 error_code text, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 payload jsonb NOT NULL, claimed_at timestamptz, reminder_year int, delivery_status text,
 FOREIGN KEY(bakery_id,customer_id) REFERENCES customers(bakery_id,id),
 FOREIGN KEY(bakery_id,customer_id,order_id) REFERENCES orders(bakery_id,customer_id,id)
);
CREATE INDEX pending ON outbound_messages(created_at) WHERE status='PENDING';
CREATE INDEX delivery_lookup ON outbound_messages(bakery_id,wamid);
-- Deny direct Supabase Data API access. Server connects as owner.
ALTER TABLE bakeries ENABLE ROW LEVEL SECURITY;
ALTER TABLE customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE outbound_messages ENABLE ROW LEVEL SECURITY;
COMMIT;
