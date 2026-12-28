BEGIN;
CREATE TABLE webhook_inbox (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 bakery_id uuid NOT NULL REFERENCES bakeries,
 body jsonb NOT NULL, dry_run boolean NOT NULL,
 attempts int NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE webhook_inbox ENABLE ROW LEVEL SECURITY;
CREATE INDEX inbox_order ON webhook_inbox(bakery_id,id) WHERE attempts<5;
ALTER TABLE outbound_messages ADD COLUMN dry_run boolean NOT NULL DEFAULT true;
COMMIT;
