# Frost Desk — Project Rules

- Stack: Node.js 20+, TypeScript (`strict: true`), Express, PostgreSQL/Supabase, Zod, `node-cron`, Vitest.
- Multi-tenant: Include `bakery_id` on all business tables (`customers`, `conversations`, `orders`, `outbound_messages`).
- Security: Verify `X-Hub-Signature-256` against the raw request buffer using `crypto.timingSafeEqual` (check buffer lengths first). Reject invalid signatures with HTTP `401`.
- WhatsApp API: Pin Graph API version in `WA_API_VERSION` env var (default `v27.0`). Use native `fetch` with jittered exponential backoff only on `429`, `5xx`, and network errors. Do not retry permanent errors (`190`, `131047`, `132001`).
- Idempotency: Deduplicate inbound `wamid` in `webhook_events` and outbound sends via `idempotency_key` in `outbound_messages`.
- Dry Run: Support `DRY_RUN=true` to test the entire order -> delivery -> cron flow locally with zero real Meta API calls.
- Secrets: Never hardcode API keys or tokens; validate all env vars via Zod at startup.
