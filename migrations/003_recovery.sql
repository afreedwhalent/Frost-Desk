BEGIN;
ALTER TABLE outbound_messages
 ADD COLUMN lease uuid,
 ADD COLUMN started_at timestamptz,
 ADD COLUMN available_at timestamptz NOT NULL DEFAULT now(),
 ADD COLUMN attempts integer NOT NULL DEFAULT 0,
 ADD COLUMN delivery_at timestamptz;
-- Existing in-flight sends lack evidence of whether a request started.
UPDATE outbound_messages SET started_at=claimed_at WHERE status='PENDING' AND claimed_at IS NOT NULL;
ALTER TABLE webhook_inbox ADD COLUMN available_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE conversations ADD COLUMN prompt_id uuid;
CREATE TABLE identity_conflicts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 bakery_id uuid NOT NULL REFERENCES bakeries,
 wamid text UNIQUE NOT NULL, message jsonb NOT NULL, dry_run boolean NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE identity_conflicts ENABLE ROW LEVEL SECURITY;
CREATE INDEX pending_customer ON outbound_messages(bakery_id,customer_id,created_at,id) WHERE status='PENDING';
COMMIT;
