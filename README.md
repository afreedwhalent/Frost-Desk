# Frost Desk

One WhatsApp Cloud API backend for several bakeries. The phone number ID selects the bakery. PostgreSQL stores each conversation, quoted order, signed webhook inbox and outbound queue. The order flow is deterministic and needs no LLM subscription. Native fetch sends messages directly to Meta. Zod checks configuration and incoming data, node-cron schedules jobs and Vitest exercises the service.

## Local setup

Use Node.js 20.19+ (tested with 24), npm, PostgreSQL 15+ and a fresh development database owned by your login. For the demo install Bash, curl and jq. Run from the repository root.

```bash
npm ci
createdb frost_desk
cp -n .env.example .env
chmod 600 .env
# Generate local credentials only in empty fields. Use your PostgreSQL login and host.
node --input-type=module <<'JS'
import fs from 'node:fs'
import {randomBytes} from 'node:crypto'
const file = fs.readFileSync('.env','utf8')
fs.writeFileSync('.env',file.replace(/^(ADMIN_API_KEY|CRON_SECRET|WA_VERIFY_TOKEN|META_APP_SECRET)=$/gm,
  (_,name)=>name+'='+randomBytes(32).toString('hex')))
JS
```

Set DATABASE_URL in .env to your own PostgreSQL connection URI, for example postgresql://localhost/frost_desk with local trust already configured. Percent-encode credentials. Keep DRY_RUN=true, NODE_ENV=development, CRON_ENABLED=false, the default prices and a blank WA_TOKEN. Never reuse the development database or these credentials for live traffic.

```bash
npm run migrate
npm run build
npm start
```

Use npm run dev for hot reload. The migration runner applies 001_init.sql, 002_inbox.sql and 003_recovery.sql in order on a fresh database. It checks table existence for repeat runs. Run migrations once per deployment before scaling workers. For Supabase use the direct PostgreSQL connection with verified TLS and a server-side owner role. All three SQL files can also be run in order in the SQL editor. RLS has no public policies. Keep the owner connection private.

## Verify locally for ₹0

In a second shell in the same checkout, run the following against your local dry-run server only.

```bash
curl -fsS http://127.0.0.1:3000/health
npm run demo
npm test
TEST_DATABASE_URL="$(node --input-type=module -e 'import "dotenv/config";process.stdout.write(process.env.DATABASE_URL)')" npm test
```

The ordinary test command skips the PostgreSQL suite unless TEST_DATABASE_URL is set. Use a disposable database where the test role can create and drop its own random schema. Graph API retry tests mock fetch. The integration suite starts a temporary HTTP listener, checks raw signatures and webhook replay, partitions two tenants with the same BSUID, confirms one order, races job claims, checks IST year rollover and verifies opt-out.

The [runnable curl walkthrough](scripts/demo.sh) creates a new demo bakery per run, submits all nine messages, checks a ₹700 quote with ₹350 advance for the default vanilla cake, confirms and delivers it, then moves only that demo order's dates to exercise both jobs immediately. The cron endpoints scan **all eligible orders** in that database. Check the server log for the UPI URI, baker card, both marketing messages and private feedback response. Dry-run logs contain message contents. Use synthetic data.

Here are the same commands for a step-by-step run. Use the default local environment from above.

```bash
read -r admin cron port < <(node --input-type=module -e 'import "dotenv/config";console.log(process.env.ADMIN_API_KEY,process.env.CRON_SECRET,process.env.PORT)')
base="http://127.0.0.1:$port"
read -r bakery phone < <(node scripts/demo.mjs seed)
customer() {
  jq -nc --arg phone "$phone" --arg body "$1" --arg id "$(node -p 'crypto.randomUUID()')" --arg ts "$(date +%s)" \
    '{object:"whatsapp_business_account",entry:[{changes:[{field:"messages",value:{metadata:{phone_number_id:$phone},messages:[{from:"910000000001",id:$id,timestamp:$ts,type:"text",text:{body:$body}}]}}]}]}' |
    curl -fsS "$base/admin/simulate-webhook" -H "Authorization: Bearer $admin" -H 'Content-Type: application/json' --data-binary @- >/dev/null
}
for message in Hi Birthday Vanilla 1 Yes '2099-05-20 morning' 'Happy Birthday' skip 'Confirm + updates'; do
  customer "$message"
done
order=$(curl -fsS "$base/admin/orders?bakery_id=$bakery&status=PENDING_ADVANCE" -H "Authorization: Bearer $admin" | jq -er '.[0].id')
for status in CONFIRMED DELIVERED; do
  curl -fsS -X PATCH "$base/admin/orders/$order/status" -H "Authorization: Bearer $admin" -H 'Content-Type: application/json' \
    -d "{\"bakery_id\":\"$bakery\",\"status\":\"$status\"}" | jq '{id,status,advance_amount_inr}'
done
node scripts/demo.mjs advance "$bakery" "$order"
for job in review celebration; do
  curl -fsS -X POST "$base/cron/$job" -H "Authorization: Bearer $cron" | jq .
done
node scripts/demo.mjs verify "$bakery" "$order"
customer 3
```

## Conversation and payment

Send a greeting to start. Choose an occasion and flavor, enter 0.5–20 kg in half-kg increments, then Yes or No for eggless. Send YYYY-MM-DD with an optional morning, afternoon, evening or flexible slot and optional occasion date following the slot. The occasion defaults to the delivery date. Enter an inscription or SKIP, then send an image, HTTPS reference or SKIP. Images store a wa-media identifier for authorized retrieval, not a permanent public URL. Retrieve expiring media promptly. Treat links and user-written fields as untrusted.

PRICES_INR is a JSON map of up to ten flavor names to whole rupees per kg. The estimate rounds to the nearest even rupee so a 50% advance is an integer. Review the summary before confirming. CANCEL clears the draft. RESTART starts over. Neither changes submitted orders. Confirm + updates enables marketing. Plain Confirm leaves existing consent unchanged. SUBSCRIBE opts in and STOP opts out. Record appropriate consent for each recipient before use.

UPI links initiate payment. They do not prove payment. Verify receipt separately before changing PENDING_ADVANCE to CONFIRMED. Only a confirmed order may be DELIVERED. Either open status can be CANCELLED. Repeating DELIVERED preserves the original timestamp. The 10% reminder is an offer for the baker to honor manually.

## HTTP and scheduling

- GET /health checks database access. GET /webhook validates hub.mode, hub.verify_token and hub.challenge. POST /webhook requires the original JSON bytes and X-Hub-Signature-256. Preserve the body through any reverse proxy.
- ADMIN_API_KEY is a **global operator** bearer credential. Keep these routes private. GET /admin/orders supports bakery_id, status and offset, with up to 100 rows. PATCH /admin/orders/:id/status requires bakery_id and status. Invalid transitions or missing orders return 409. POST /admin/simulate-webhook takes a Meta envelope and is disabled in live production.
- POST /cron/review and POST /cron/celebration require a separate CRON_SECRET bearer credential. They report new queue entries, not delivery receipts. CRON_ENABLED=true runs reviews every 15 minutes and reminders daily at 10 AM Asia/Kolkata. If disabled, call both endpoints from an external scheduler at the same cadence.
- Only opted-in customers of active bakeries receive marketing. Reviews become due three hours after delivery. An idle customer can reply 1–5 within 30 days. During an order, use RATE 3 for feedback, 3 KG for weight or ORDER 3 to answer a question with a number. Interactive selections expire after each step. Low scores lead with private feedback and still have a public review option to avoid selective Google review solicitation. High scores receive the public link. Reminders match a prior occasion by month and day 14 days ahead in IST, with three days of catch-up if a run is missed. Update the approved reminder wording below before enabling catch-up in production. February 29 matches only leap years. Repeated orders for the same celebration, date and customer share one reminder key.
- Service replies require a customer message within the last 24 hours. Older events do not advance drafts. STOP is still honored. Scheduled outreach and order cards use templates.

## Live onboarding

1. Use a dedicated production database. Configure a single Meta app and system-user token authorized for all enrolled numbers. Set NODE_ENV=production, DRY_RUN=false, WA_TOKEN, META_APP_SECRET, a private WA_VERIFY_TOKEN and separate random ADMIN_API_KEY and CRON_SECRET values. The latter four require at least 16 characters each. Pin WA_API_VERSION (default v27.0) to a supported version. Confirm availability and BSUID addressing with your Meta account before launch.
2. Add each bakery using its real Cloud API phone number ID, verified UPI handle, HTTPS links, IANA timezone and an opted-in staff WhatsApp destination. The following example uses synthetic data. The baker_group_number column expects an individual enabled WhatsApp number in international digits. It does not provide arbitrary WhatsApp group delivery.
```sql
INSERT INTO bakeries(name,phone_number_id,baker_group_number,upi_id,google_review_url,private_feedback_url)
VALUES ('Frost Demo','100001','910000000000','demo@upi','https://example.org/reviews','https://example.org/feedback');
```
3. Submit the templates below for each business account and verify approval, language, category, parameter order, deep link rendering and staff alert eligibility. Meta controls availability and classification. Use a sandbox number for acceptance testing.
4. Deploy behind HTTPS with ingress limits, restricted admin/cron access, secret management, database backups and retention controls. Subscribe the Meta app to messages at the public /webhook endpoint. Verify handshake, inbound delivery and status callbacks. Enable scheduling only after the end-to-end check.

## WhatsApp Manager template submissions

Use en_US, positional text variables, body only, no header, footer or buttons. Keep names and positions synchronized with src/whatsapp/types.ts. The review prompt expects a typed digit.

### order_confirmation_utility · Utility

> We received cake order {{1}}. Your order details are {{2}}. To reserve the order, pay the 50% advance using {{3}}. We will confirm after payment verification.

Sample values in order — FD123, Birthday vanilla 1 kg delivery 2030-05-20 total INR 700 advance INR 350, upi://pay?pa=demo%40upi&pn=Frost%20Demo&am=350&cu=INR

### baker_alert_utility · Utility

> New cake order {{1}} is awaiting an advance. Customer contact {{2}}. Order details {{3}}. Verify the payment before confirming.

Sample values — FD123, 910000000001, Birthday vanilla 1 kg delivery 2030-05-20 total INR 700 advance INR 350

### review_request_marketing · Marketing

> Thank you for choosing {{1}}. How was your {{2}} cake? Reply with a number from 1 to 5, where 5 is excellent. Reply STOP to unsubscribe.

Sample values — Frost Demo, Vanilla

### celebration_reminder_marketing · Marketing

> Your {{1}} is coming up! Last time you chose {{2}}. Order early from {{3}} for 10% off your celebration cake. Reply ORDER to begin or STOP to unsubscribe.

Sample values — Birthday, Vanilla, Frost Demo

## Reliability and recovery

A verified change is saved before HTTP 200. The polling worker serializes events per tenant, commits the inbound wamid, conversation, order and unique outbound keys together, and removes processed inbox entries. Unsupported messages are logged and skipped. Failed inbox entries retry after 5, 10, 20 and 40 seconds and stop after five attempts. Inspect affected rows before resetting attempts. Use separate databases for live and demo data even though queued work is tagged by mode.

PostgreSQL row locks and unique keys serialize competing claims. SENT means Graph accepted the send or dry-run simulated it. Check delivery_status for subsequent receipts. Four workers handle independent customers while preserving per-customer ordering. Retry only confirmed connection setup failures, HTTP 429 and 5xx, up to five retries with jitter and a 30-second cap. Permanent Meta codes take precedence. Network timeouts can leave acceptance uncertain. No database transaction can guarantee exactly-once delivery across Meta's network boundary. After two minutes the worker recovers claims that never began sending and flags interrupted attempts as UNKNOWN_OUTCOME. Timeouts and unreadable success responses also require reconciliation. STOP cancels waiting marketing sends and consent is rechecked at every attempt. An already transmitted request cannot be withdrawn. Reconcile against Meta before authorizing any manual resend. Failed keys remain reserved to prevent repeated billing. Monitor these queries and application error logs.

```sql
SELECT id,bakery_id,attempts,created_at FROM webhook_inbox WHERE attempts>=5;
SELECT id,bakery_id,status,error_code,delivery_status,claimed_at FROM outbound_messages
WHERE status='FAILED' OR delivery_status='failed' OR (status='PENDING' AND created_at<now()-interval '10 minutes');
```

## References

[WhatsApp Cloud API](https://developers.facebook.com/docs/whatsapp/cloud-api/), [great-detail](https://github.com/great-detail/WhatsApp-JS-SDK) and [Kapso](https://github.com/gokapso/whatsapp-cloud-api-js) inform the integration approach. The service uses the official HTTPS endpoint without a WhatsApp Web client. [Zod](https://github.com/colinhacks/zod) and [Vitest](https://github.com/vitest-dev/vitest) are direct dependencies. PostgreSQL inbox/outbox tables and node-cron cover this workflow without a second queue runtime.

## Operator recovery

Both operations require the global admin bearer token. Use a private connection and verify the bakery UUID before making changes.

- POST /admin/outbound/:id/reconcile accepts the failed outbound row UUID and a JSON body containing bakery_id, expected_error and outcome. For confirmed provider acceptance use outcome `accepted` with the real wamid. For verified non-delivery use `verified_not_sent` only after correcting the underlying cause. This requeues the existing key with a fresh retry budget. Never replay an unresolved timeout. HTTP 409 means the record is ineligible or changed. OPTED_OUT is never manually retried.
- Check identity_conflicts for phone and BSUID collisions. Verify account ownership externally and correct the customer mapping under operator supervision. POST /admin/identity-conflicts/:id/replay with bakery_id in JSON retries the quarantined message only if exactly one matching customer remains and the message is current. Older STOP requests are honored. Other expired messages require fresh customer contact. Treat quarantined messages as sensitive customer data.

## Existing Render web service

Use the linked main branch with build command `npm ci --include=dev && npm run build`, start command `npm start`, and health check path `/health`. Render supplies PORT and RENDER=true. On Render the API uses production routing and applies pending migrations under a transaction lock before listening. Use a dedicated PostgreSQL database with migration permissions. For an existing database take a backup before upgrades.

Set DATABASE_URL to the complete PostgreSQL URI. Set distinct META_APP_SECRET, WA_VERIFY_TOKEN, ADMIN_API_KEY and CRON_SECRET values of at least 16 characters each. Use the real Meta app secret for signed webhooks. Start with DRY_RUN=true and CRON_ENABLED=false. WA_TOKEN is required for DRY_RUN=false. Leave PRICES_INR and WA_API_VERSION unset to use the defaults. Keep credentials in Render Environment only. The startup error names invalid settings without printing values. Free instances can sleep, so use an external scheduler or an always-on service for reliable scheduling.
