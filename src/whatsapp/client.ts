import { permitted, rememberFailure } from "../demo.js";
import { z } from "zod";

import { env } from "../config/env.js";
import { pool, transaction, type DB } from "../db.js";
import type { Payload, Content } from "./types.js";

export type Recipient = {
  bakery: string;
  customer: string;
  to: string;
  order?: string;
};
export async function enqueue(
  db: DB,
  r: Recipient,
  key: string,
  body: Content,
  year?: number,
  target?: string,
) {
  const name = body.type === "template" ? body.template.name : null;
  const kind = name
    ? name.endsWith("_marketing")
      ? "marketing"
      : "utility"
    : "service";
  // Keep marketing metadata for STOP and rating handling, but only send
  // requested previews inside the tester's active service window.
  if (env.DEMO_MODE && body.type === "template") {
    const [occasion, flavor] = body.template.components[0].parameters.map(
      (p) => p.text,
    );
    if (name === "review_request_marketing")
      body = {
        type: "text",
        text: {
          body:
            "Demo review • How was your " +
            flavor +
            " cake? Reply RATE 1 to RATE 5. STOP unsubscribes.",
        },
      };
    else if (name === "celebration_reminder_marketing")
      body = {
        type: "text",
        text: {
          body:
            "Demo reminder preview • Your " +
            occasion +
            " is coming up! Last time you chose " +
            flavor +
            ". Preview offer: 10% off. STOP unsubscribes.",
        },
      };
    else throw Error("Unexpected demo template");
  }
  const payload: Payload = { messaging_product: "whatsapp", to: r.to, ...body };
  const result = await db.query(
    `INSERT INTO outbound_messages(bakery_id,customer_id,order_id,idempotency_key,message_type,template_name,payload,reminder_year,dry_run,offer_until)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT(idempotency_key) DO NOTHING`,
    [
      r.bakery,
      r.customer,
      r.order,
      r.bakery + ":" + key,
      kind,
      name,
      payload,
      year,
      env.DRY_RUN,
      target,
    ],
  );
  return result.rowCount === 1;
}
const permanent = new Set([10, 190, 131047, 132001, 131049, 131066]);
export function retryable(http: number, code?: number) {
  return (
    !permanent.has(code ?? 0) && (http === 429 || (http >= 500 && http < 600))
  );
}
const success = z.object({
  messages: z.array(z.object({ id: z.string().min(1) })).nonempty(),
});
const failure = z.object({ error: z.object({ code: z.number() }) });
type Result = { id: string } | { error: string; transient?: boolean };
export async function send(
  phone: string,
  payload: Payload,
  last: Date | null,
  diagnosticId?: string,
): Promise<Result> {
  if (
    env.DEMO_MODE &&
    (!permitted(phone, payload.to) || payload.type === "template")
  )
    return { error: "DEMO_BLOCKED" };
  if (
    payload.type !== "template" &&
    (!last || Date.now() - last.getTime() >= 86400000)
  )
    return { error: "WINDOW_CLOSED" };
  if (env.DRY_RUN) {
    console.info("DRY_RUN", payload.type);
    return { id: "dry." + crypto.randomUUID() };
  }
  try {
    const res = await fetch(
      `https://graph.facebook.com/${env.WA_API_VERSION}/${phone}/messages`,
      {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(10000),
        headers: {
          Authorization: "Bearer " + env.WA_TOKEN,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      },
    );
    const json: unknown = await res.json().catch(() => null);
    if (res.ok) {
      const parsed = success.safeParse(json);
      return parsed.success
        ? parsed.data.messages[0]
        : { error: "UNKNOWN_RESPONSE" };
    }
    const code = failure.safeParse(json).data?.error.code;
    if (env.DEMO_MODE) {
      const record = z
        .record(z.string(), z.unknown())
        .safeParse((json as { error?: unknown } | null)?.error).data;
      if (diagnosticId && record) {
        const data = record.error_data as { details?: unknown } | null;
        const fields = [
          record.message,
          record.error_user_title,
          record.error_user_msg,
          data?.details,
        ];
        rememberFailure(
          diagnosticId,
          fields.filter((value) => typeof value === "string").join(" "),
        );
      }
      const e = z
        .object({
          error: z.object({
            error_subcode: z.int().optional(),
            message: z.string().optional(),
            error_data: z.object({ details: z.string().optional() }).optional(),
          }),
        })
        .safeParse(json).data?.error;
      const details = [e?.message, e?.error_data?.details].join(" ");
      const reasons: [RegExp, string][] = [
        [/appsecret.proof/i, "app-secret-proof"],
        [/allow.?list|recipient.*list|test recipient/i, "recipient-list"],
        [/test (phone|number|account)|test waba/i, "test-account"],
        [
          /business verification|verify your business/i,
          "business-verification",
        ],
        [/app review|advanced access/i, "app-review"],
        [/whatsapp_business_messaging/i, "messaging-permission"],
        [/payment|billing/i, "billing"],
        [/restricted|disabled|blocked|suspended/i, "restriction"],
        [/access token/i, "token"],
        [/register/i, "registration"],
        [/permission/i, "permission"],
      ];
      // Do not log Graph's free-form response: it can contain personal data.
      const reason =
        reasons.find(([pattern]) => pattern.test(details))?.[1] ??
        "unspecified";
      console.warn(
        "Demo rejection",
        res.status,
        code ?? 0,
        e?.error_subcode ?? 0,
        reason,
      );
    }
    return {
      error: String(code ?? res.status),
      transient: retryable(res.status, code) || undefined,
    };
  } catch (e) {
    // Only pre-connection failures prove that Meta could not accept the send.
    const cause = z
      .object({ cause: z.object({ code: z.string() }) })
      .safeParse(e);
    if (
      cause.success &&
      [
        "ENOTFOUND",
        "EAI_AGAIN",
        "ECONNREFUSED",
        "UND_ERR_CONNECT_TIMEOUT",
      ].includes(cause.data.cause.code)
    )
      return { error: "CONNECT", transient: true };
    return { error: "UNKNOWN_OUTCOME" };
  }
}
type Work = {
  id: string;
  lease: string;
  attempts: number;
  phone_number_id: string;
  payload: Payload;
  last_inbound_at: Date | null;
  idempotency_key: string;
};
export function retryDelay(attempt: number) {
  return Math.min(30000, 1000 * 2 ** attempt * (0.5 + Math.random()));
}
// Completing a send and recording its scheduling marker must commit together.
async function complete(db: DB, id: string, wamid: string) {
  const {
    rows: [m],
  } = await db.query(
    `UPDATE outbound_messages SET status='SENT',accepted_at=now(),wamid=$2,error_code=NULL,lease=NULL
 WHERE id=$1 RETURNING bakery_id,order_id,template_name,reminder_year`,
    [id, wamid],
  );
  if (m.template_name === "review_request_marketing")
    await db.query(
      "UPDATE orders SET review_sent_at=now() WHERE id=$1 AND bakery_id=$2",
      [m.order_id, m.bakery_id],
    );
  if (m.reminder_year)
    await db.query(
      "UPDATE orders SET reminder_sent_for_year=greatest(reminder_sent_for_year,$3) WHERE id=$1 AND bakery_id=$2",
      [m.order_id, m.bakery_id, m.reminder_year],
    );
}
export function reconcile(
  bakery: string,
  id: string,
  expected: string,
  wamid?: string,
) {
  return transaction(async (db) => {
    const found = await db.query(
      `SELECT id FROM outbound_messages WHERE bakery_id=$1 AND id=$2 AND dry_run=$3 AND status='FAILED' AND error_code=$4 AND error_code<>'OPTED_OUT' FOR UPDATE`,
      [bakery, id, env.DRY_RUN, expected],
    );
    if (!found.rowCount) return false;
    if (wamid) await complete(db, id, wamid);
    else
      await db.query(
        `UPDATE outbound_messages SET status='PENDING',attempts=0,claimed_at=NULL,started_at=NULL,lease=NULL,error_code=NULL,available_at=now() WHERE id=$1`,
        [id],
      );
    return true;
  });
}
async function deliver() {
  const {
    rows: [row],
  } = await pool.query<Work>(
    `
 WITH candidate AS (
 SELECT m.id,b.phone_number_id FROM outbound_messages m JOIN bakeries b ON b.id=m.bakery_id
 WHERE b.is_active AND m.dry_run=$1 AND m.status='PENDING' AND m.claimed_at IS NULL AND m.available_at<=now()
 AND NOT EXISTS (SELECT FROM outbound_messages p WHERE p.dry_run=m.dry_run AND p.customer_id=m.customer_id AND p.bakery_id=m.bakery_id AND p.status='PENDING' AND (p.created_at,p.id)<(m.created_at,m.id))
 ORDER BY m.created_at LIMIT 1 FOR UPDATE OF m SKIP LOCKED)
 UPDATE outbound_messages m SET claimed_at=now(),lease=gen_random_uuid() FROM candidate t WHERE m.id=t.id RETURNING m.*,t.phone_number_id`,
    [env.DRY_RUN],
  );
  if (!row) return false;
  // STOP cancels queued rows. Recheck the current consent on every attempt.
  const {
    rows: [ready],
  } = await pool.query<Work>(
    `UPDATE outbound_messages m SET started_at=now(),attempts=attempts+1
 FROM customers c WHERE m.id=$1 AND m.lease=$2 AND m.status='PENDING' AND m.customer_id=c.id AND m.bakery_id=c.bakery_id
 AND (m.message_type<>'marketing' OR c.marketing_opt_in) RETURNING c.last_inbound_at`,
    [row.id, row.lease],
  );
  const result: Result = ready
    ? await send(
        row.phone_number_id,
        row.payload,
        ready.last_inbound_at,
        row.id,
      )
    : { error: "OPTED_OUT" };
  await transaction(async (db) => {
    if (
      !(
        await db.query(
          "SELECT id FROM outbound_messages WHERE id=$1 AND lease=$2 AND status='PENDING' FOR UPDATE",
          [row.id, row.lease],
        )
      ).rowCount
    )
      return;
    if ("id" in result) return complete(db, row.id, result.id);
    const retry =
      !row.idempotency_key.includes(":demo-check:") &&
      result.transient === true &&
      row.attempts < 5;
    await db.query(
      `UPDATE outbound_messages SET status=CASE WHEN $2 THEN 'PENDING' ELSE 'FAILED' END,
 lease=NULL,claimed_at=NULL,started_at=NULL,error_code=$3,available_at=now()+$4*interval '1 millisecond'
 WHERE id=$1`,
      [row.id, retry, result.error, retryDelay(row.attempts)],
    );
    if (!retry) console.warn("Outbound failed", row.id, result.error);
  });
  return true;
}
let active: Promise<void> | undefined;
async function worker() {
  while (await deliver()) {
    /* claim next customer */
  }
}
export function drain() {
  return (active ??= (async () => {
    await pool.query(
      `UPDATE outbound_messages SET
 status=CASE WHEN started_at IS NULL THEN 'PENDING' ELSE 'FAILED' END,
 error_code=CASE WHEN started_at IS NULL THEN NULL ELSE 'UNKNOWN_OUTCOME' END,
 claimed_at=NULL,lease=NULL WHERE dry_run=$1 AND status='PENDING' AND claimed_at<now()-interval '2 minutes'`,
      [env.DRY_RUN],
    );
    const results = await Promise.allSettled(Array.from({ length: 4 }, worker));
    for (const result of results)
      if (result.status === "rejected") throw result.reason;
  })().finally(() => {
    active = undefined;
  }));
}
