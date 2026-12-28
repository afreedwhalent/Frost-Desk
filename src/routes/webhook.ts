import { permitted, demoSender } from "../demo.js";
import { track } from "../background.js";
import express from "express";
import { env } from "../config/env.js";
import { equal, verify } from "../security/signature.js";
import { pool, transaction, type DB } from "../db.js";
import {
  change,
  hook,
  message,
  status,
  say,
  template,
  type Message,
} from "../whatsapp/types.js";
import { enqueue, drain } from "../whatsapp/client.js";
import {
  step,
  summary,
  upi,
  type State,
  type Draft,
} from "../flows/cakeOrderFsm.js";
type Bakery = {
  phone_number_id: string;
  id: string;
  name: string;
  baker_group_number: string;
  upi_id: string;
  today: string;
  earliest: string;
  prices: Record<string, number> | null;
  lead_days: number;
  daily_limit: number | null;
  closed_days: number[];
  support_number: string | null;
  privacy_url: string | null;
  google_review_url: string;
  private_feedback_url: string;
};
function content(m: Message) {
  switch (m.type) {
    case "text":
      return m.text.body.trim();
    case "button":
      return m.button.text;
    case "image":
      return "";
    case "interactive":
      return "button_reply" in m.interactive
        ? m.interactive.button_reply.id
        : m.interactive.list_reply.id;
  }
}
async function receive(db: DB, b: Bakery, m: Message, name?: string) {
  if (env.DEMO_MODE && !permitted(b.phone_number_id, m.from)) return;
  const inserted = await db.query(
    "INSERT INTO webhook_events(bakery_id,wamid,event_type) VALUES($1,$2,'message') ON CONFLICT DO NOTHING",
    [b.id, m.id],
  );
  if (!inserted.rowCount) return;
  const ids = [b.id, m.from, m.from_user_id, name, Number(m.timestamp)];
  const found = await db.query<{ id: string }>(
    `SELECT id FROM customers WHERE bakery_id=$1 AND (wa_phone=$2 OR bsuid=$3) FOR UPDATE`,
    ids.slice(0, 3),
  );
  if (found.rows.length > 1) {
    await db.query(
      "INSERT INTO identity_conflicts(bakery_id,wamid,message,dry_run) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING",
      [b.id, m.id, m, env.DRY_RUN],
    );
    console.warn("Conflicting identities", b.id);
    return;
  }
  const customer =
    found.rows[0]?.id ??
    (
      await db.query<{ id: string }>(
        "INSERT INTO customers(bakery_id,wa_phone,bsuid) VALUES($1,$2,$3) RETURNING id",
        ids.slice(0, 3),
      )
    ).rows[0].id;
  await db.query(
    `UPDATE customers SET wa_phone=coalesce($2,wa_phone),bsuid=coalesce($3,bsuid),name=coalesce($4,name),
 last_inbound_at=greatest(last_inbound_at,least(now(),to_timestamp($5))) WHERE bakery_id=$1 AND id=$6`,
    [...ids, customer],
  );
  // Ignore stale confirmations after the customer service window has closed.
  if (
    Date.now() - Number(m.timestamp) * 1000 >= 86400000 &&
    !/^stop$/i.test(content(m))
  )
    return;
  const r = { bakery: b.id, customer, to: m.from || m.from_user_id! };
  let text = content(m);
  const key = "reply:" + m.id;
  if (env.DEMO_MODE && /^help$/i.test(text))
    return enqueue(
      db,
      r,
      key,
      say(
        "Frost Bakery demo. No money changes hands. RESTART starts a new order. After delivery, send REVIEW or REMIND to try follow-ups.",
      ),
    );
  if (/^help$|^human$/i.test(text))
    return enqueue(
      db,
      r,
      key,
      say(
        b.support_number
          ? "Talk to the baker: https://wa.me/" +
              b.support_number +
              " • Your draft is saved."
          : "Please contact the bakery directly for assistance. Your draft is saved.",
      ),
    );
  const recordConsent = async (source: string) => {
    await db.query(
      "INSERT INTO consent_events(bakery_id,customer_id,source,wamid) VALUES($1,$2,$3,$4)",
      [b.id, customer, source, m.id],
    );
  };
  if (m.type === "button" && !/^stop$/i.test(text)) return;
  if (/^(stop|subscribe)$/i.test(text)) {
    const opt = text.toLowerCase() === "subscribe";
    await db.query(
      "UPDATE customers SET marketing_opt_in=$3 WHERE bakery_id=$1 AND id=$2",
      [b.id, customer, opt],
    );
    await recordConsent(opt ? "subscribe" : "stop");
    if (!opt)
      await db.query(
        `UPDATE outbound_messages SET status='FAILED',error_code='OPTED_OUT',lease=NULL
      WHERE bakery_id=$1 AND customer_id=$2 AND message_type='marketing' AND status='PENDING' AND started_at IS NULL`,
        [b.id, customer],
      );
    return enqueue(
      db,
      r,
      key,
      say(
        opt
          ? "Subscribed to review and celebration offers. Reply STOP to unsubscribe."
          : "Unsubscribed from review and celebration offers.",
      ),
    );
  }
  if (env.DEMO_MODE && /^(review|remind)$/i.test(text)) {
    const [order] = (
      await db.query(
        `SELECT o.id,o.flavor,o.occasion FROM orders o JOIN customers c ON c.id=o.customer_id AND c.bakery_id=o.bakery_id WHERE o.bakery_id=$1 AND o.customer_id=$2 AND o.status='DELIVERED' AND c.marketing_opt_in ORDER BY o.delivered_at DESC LIMIT 1`,
        [b.id, customer],
      )
    ).rows;
    if (!order)
      return enqueue(
        db,
        r,
        key,
        say("First mark a demo order delivered and opt in with SUBSCRIBE."),
      );
    return enqueue(
      db,
      { ...r, order: order.id },
      key,
      /^review$/i.test(text)
        ? template("review_request_marketing", b.name, order.flavor)
        : template(
            "celebration_reminder_marketing",
            order.occasion,
            order.flavor,
            b.name,
          ),
    );
  }
  const {
    rows: [chat],
  } = await db.query<{
    state: State;
    draft_order: Draft;
    prompt_id: string | null;
  }>(
    "SELECT state,draft_order,prompt_id FROM conversations WHERE bakery_id=$1 AND customer_id=$2",
    [b.id, customer],
  );
  if (m.type === "interactive") {
    if (!chat?.prompt_id || !text.startsWith(chat.prompt_id + ":"))
      return enqueue(
        db,
        r,
        key,
        say("That choice expired. Use the latest question or type RESTART."),
      );
    text = text.slice(chat.prompt_id.length + 1);
  }
  const rating = /^(rate\s+)?([1-5])(\s*(?:stars?|⭐))?$/i.exec(text);
  if (rating && m.type === "text") {
    const review = await db.query(
      `SELECT id FROM orders WHERE bakery_id=$1 AND customer_id=$2 AND review_sent_at>now()-interval '30 days' ORDER BY review_sent_at DESC LIMIT 1`,
      [b.id, customer],
    );
    if (
      review.rowCount &&
      chat &&
      chat.state !== "IDLE" &&
      !rating[1] &&
      !rating[3]
    )
      return enqueue(
        db,
        r,
        key,
        say(
          "For feedback reply RATE " +
            rating[2] +
            ". To continue the order reply ORDER " +
            rating[2] +
            " or " +
            rating[2] +
            " KG for weight.",
        ),
      );
    if (review.rowCount) {
      await db.query(
        "UPDATE orders SET rating=$1,rated_at=now() WHERE bakery_id=$2 AND id=$3",
        [Number(rating[2]), b.id, review.rows[0].id],
      );
      return enqueue(
        db,
        r,
        key,
        say(
          env.DEMO_MODE
            ? "Demo rating saved. Thank you!"
            : +rating[2] >= 4
              ? "Thank you! Share your experience: " + b.google_review_url
              : "We’re sorry. Please tell the bakery privately: " +
                b.private_feedback_url +
                "\nYou can also leave a public review: " +
                b.google_review_url,
        ),
      );
    }
  }
  if (m.type === "text") {
    text = text.replace(/^order\s+([1-5])$/i, "$1");
    if (chat?.state === "AWAITING_WEIGHT") text = text.replace(/\s*kg$/i, "");
  }
  if (m.type === "image")
    return enqueue(
      db,
      r,
      key,
      say(
        "Images are not stored here. Type HELP to send your design directly to the baker.",
      ),
    );
  const draft = chat?.draft_order ?? {};
  let offer: string | undefined;
  if (
    chat?.state === "AWAITING_PHOTO" ||
    chat?.state === "AWAITING_CONFIRMATION"
  ) {
    offer = (
      await db.query(
        `SELECT m.id FROM outbound_messages m JOIN orders o ON m.order_id=o.id
    WHERE m.bakery_id=$1 AND m.customer_id=$2 AND m.status='SENT' AND m.dry_run=$3
    AND m.delivery_status IS DISTINCT FROM 'failed' AND m.offer_until=$4::date AND m.offer_until>=$5::date
    AND lower(o.occasion)=lower($6) AND NOT EXISTS(SELECT FROM orders taken WHERE taken.offer_id=m.id)
    ORDER BY m.accepted_at DESC LIMIT 1`,
        [
          b.id,
          customer,
          env.DRY_RUN,
          draft.occasionDate,
          b.today,
          draft.occasion,
        ],
      )
    ).rows[0]?.id;
  }
  const next = step(
    chat?.state ?? "IDLE",
    draft,
    text,
    b.today,
    b.prices ?? env.PRICES_INR,
    offer,
  );
  if (
    next.state === "AWAITING_OCCASION" &&
    next.reply?.type === "interactive"
  ) {
    next.reply.interactive.body.text =
      b.name +
      " • " +
      next.reply.interactive.body.text +
      (b.privacy_url ? "\nPrivacy: " + b.privacy_url : "");
  }
  if (next.state === "AWAITING_DATE" && next.reply?.type === "text")
    next.reply.text.body += " Earliest booking: " + b.earliest;
  const date =
    next.order?.date ??
    (next.state === "AWAITING_INSCRIPTION" ? next.draft.date : undefined);
  if (date) {
    const full =
      b.daily_limit &&
      (
        await db.query(
          "SELECT count(*)::int >= $3 AS full FROM orders WHERE bakery_id=$1 AND delivery_date=$2 AND status<>'CANCELLED'",
          [b.id, date, b.daily_limit],
        )
      ).rows[0].full;
    if (
      date < b.earliest ||
      b.closed_days.includes(new Date(date).getUTCDay()) ||
      full
    ) {
      await db.query(
        "UPDATE conversations SET state='AWAITING_DATE',draft_order=draft_order-'date'-'occasionDate'-'offer',prompt_id=NULL,updated_at=now() WHERE bakery_id=$1 AND customer_id=$2",
        [b.id, customer],
      );
      return enqueue(
        db,
        r,
        key,
        say(
          "That date is unavailable. Choose another open day on or after " +
            b.earliest +
            " (YYYY-MM-DD).",
        ),
      );
    }
  }
  if (
    next.order &&
    ((next.order.offer && next.order.offer !== offer) ||
      Math.round((next.order.price + (next.order.discount ?? 0)) * 100) !==
        (b.prices ?? env.PRICES_INR)[next.order.flavor] *
          next.order.weight *
          100 ||
      !next.order.fulfillment)
  )
    return enqueue(db, r, key, say("This quote has expired. Please RESTART."));
  const prompt = crypto.randomUUID();
  if (next.reply?.type === "interactive") {
    const interactive = next.reply.interactive;
    const choices =
      interactive.type === "button"
        ? interactive.action.buttons.map((b) => b.reply)
        : interactive.action.sections.flatMap((s) => s.rows);
    for (const choice of choices) choice.id = prompt + ":" + choice.id;
  }
  await db.query(
    `INSERT INTO conversations(bakery_id,customer_id,state,draft_order,prompt_id) VALUES($1,$2,$3,$4,$5)
 ON CONFLICT(bakery_id,customer_id) DO UPDATE SET state=excluded.state,draft_order=excluded.draft_order,prompt_id=excluded.prompt_id,updated_at=now()`,
    [b.id, customer, next.state, next.draft, prompt],
  );
  if (next.reply) return enqueue(db, r, key, next.reply);
  const c = next.order!;
  if (next.consent) await recordConsent("confirm_updates");
  if (next.consent)
    await db.query(
      "UPDATE customers SET marketing_opt_in=true WHERE bakery_id=$1 AND id=$2",
      [b.id, customer],
    );
  const order = (
    await db.query<{ id: string }>(
      `INSERT INTO orders(bakery_id,customer_id,occasion,occasion_date,flavor,weight_kg,is_eggless,delivery_date,delivery_slot,inscription,fulfillment,estimated_price_inr,advance_amount_inr,discount_inr,offer_id)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
      [
        b.id,
        customer,
        c.occasion,
        c.occasionDate,
        c.flavor,
        c.weight,
        c.eggless,
        c.date,
        c.slot,
        c.inscription,
        c.fulfillment,
        c.price,
        c.advance,
        c.discount,
        c.offer,
      ],
    )
  ).rows[0].id;
  if (env.DEMO_MODE) {
    await enqueue(
      db,
      { ...r, order },
      "order:" + order,
      say("Demo order received. No payment needed. " + summary(c)),
    );
    return enqueue(
      db,
      { ...r, order },
      "baker:" + order,
      say(
        "Demo baker alert • " +
          summary(c) +
          " — Open the Frost Desk dashboard to simulate payment and mark delivered.",
      ),
    );
  }
  const link = upi(b.upi_id, b.name, c.advance);
  await enqueue(
    db,
    { ...r, order },
    "order:" + order,
    template("order_confirmation_utility", order, summary(c), link),
  );
  await enqueue(
    db,
    { ...r, order, to: b.baker_group_number },
    "baker:" + order,
    template("baker_alert_utility", order, r.to, summary(c)),
  );
}
// Only one durable insert on the acknowledgement path.
export async function ingest(input: unknown) {
  const parsed = hook.safeParse(input);
  if (!parsed.success) {
    console.warn("Unsupported webhook envelope");
    return false;
  }
  const changes = parsed.data.entry
    .flatMap((e) => e.changes)
    .flatMap((c) => {
      const v = change.safeParse(c.value);
      if (c.field === "messages" && v.success) {
        if (env.DEMO_MODE) {
          if (
            !env.DEMO_PHONE ||
            v.data.metadata.phone_number_id !== demoSender
          ) {
            console.warn(
              "Demo webhook",
              env.DEMO_PHONE ? "sender ID mismatch" : "locked",
            );
            return [];
          }
          v.data.contacts = [];
          v.data.messages = v.data.messages.filter((item) => {
            const m = message.safeParse(item);
            const allowed = permitted(demoSender, m.data?.from);
            console.info(
              "Demo webhook",
              allowed
                ? "accepted"
                : !m.success
                  ? "unsupported payload"
                  : !m.data.from
                    ? "phone absent"
                    : "recipient mismatch",
            );
            return allowed;
          });
          if (!v.data.messages.length && !v.data.statuses.length) return [];
        }
        return [v.data];
      }
      console.warn("Unsupported webhook change");
      return [];
    })
    .sort((a, b) =>
      a.metadata.phone_number_id.localeCompare(b.metadata.phone_number_id),
    );
  if (changes.length) {
    const saved = await pool.query(
      `INSERT INTO webhook_inbox(bakery_id,body,dry_run)
 SELECT b.id,item,$2 FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS x(item,n)
 JOIN bakeries b ON b.phone_number_id=item->'metadata'->>'phone_number_id' AND b.is_active ORDER BY n`,
      [JSON.stringify(changes), env.DRY_RUN],
    );
    if (saved.rowCount !== changes.length)
      console.warn("Inactive or unknown bakery");
  }
  return true;
}
// Serialize each bakery's events while allowing other tenants to make progress.
async function consume() {
  return transaction(async (db) => {
    const row = (
      await db.query<{ id: string; body: unknown; bakery_id: string }>(
        `
 SELECT i.* FROM webhook_inbox i WHERE i.attempts<5 AND i.available_at<=now() AND i.dry_run=$1
 AND NOT EXISTS(SELECT FROM webhook_inbox j WHERE j.bakery_id=i.bakery_id AND j.dry_run=i.dry_run AND j.attempts<5 AND j.id<i.id)
 ORDER BY i.id LIMIT 1 FOR UPDATE SKIP LOCKED`,
        [env.DRY_RUN],
      )
    ).rows[0];
    if (!row) return false;
    await db.query("SAVEPOINT processing");
    try {
      const v = change.parse(row.body);
      const b = (
        await db.query<Bakery>(
          `SELECT *,to_char(now() AT TIME ZONE timezone,'YYYY-MM-DD') AS today,to_char((now() AT TIME ZONE timezone)::date+lead_days,'YYYY-MM-DD') AS earliest FROM bakeries WHERE id=$1 AND is_active FOR UPDATE`,
          [row.bakery_id],
        )
      ).rows[0];
      if (b) {
        for (const item of v.messages) {
          const m = message.safeParse(item);
          if (m.success)
            await receive(
              db,
              b,
              m.data,
              v.messages.length === 1
                ? v.contacts[0]?.profile?.name
                : undefined,
            );
          else console.warn("Skipping unsupported message");
        }
        for (const item of v.statuses) {
          const s = status.safeParse(item);
          if (!s.success) {
            console.warn("Skipping unknown status");
            continue;
          }
          const { id, status: state, timestamp } = s.data;
          if (env.DEMO_MODE) {
            const code = (item as { errors?: { code?: number }[] }).errors?.[0]
              ?.code;
            console.info(
              "Demo receipt",
              ["sent", "read", "failed", "delivered"].includes(state)
                ? state
                : "other",
              Number.isInteger(code) ? code : 0,
            );
          }
          const saved = await db.query(
            "INSERT INTO webhook_events(bakery_id,event_type,status_key) VALUES($1,'status',$2) ON CONFLICT DO NOTHING",
            [b.id, JSON.stringify([id, state, timestamp])],
          );
          if (saved.rowCount)
            await db.query(
              `UPDATE outbound_messages SET delivery_status=$3,delivery_at=to_timestamp($4)
 WHERE bakery_id=$1 AND wamid=$2 AND (delivery_at IS NULL OR delivery_at<=to_timestamp($4))
 AND coalesce(array_position(array['sent','failed','delivered','read'],delivery_status),0)
 <=array_position(array['sent','failed','delivered','read'],$3)`,
              [b.id, id, state, Number(timestamp)],
            );
        }
      }
      await db.query("DELETE FROM webhook_inbox WHERE id=$1", [row.id]);
    } catch {
      await db.query("ROLLBACK TO SAVEPOINT processing");
      await db.query(
        "UPDATE webhook_inbox SET attempts=attempts+1,available_at=now()+power(2,attempts)*interval '5 seconds' WHERE id=$1",
        [row.id],
      );
      console.error("Inbox processing failed", row.id);
    }
    return true;
  });
}
export async function processInbox() {
  while (await consume()) {
    /* durable queue */
  }
}
export async function dispatch() {
  await processInbox();
  await drain();
}
export const webhook = express.Router();
webhook.get("/", (req, res) => {
  const q = req.query;
  if (
    q["hub.mode"] === "subscribe" &&
    typeof q["hub.verify_token"] === "string" &&
    equal(q["hub.verify_token"], env.WA_VERIFY_TOKEN) &&
    typeof q["hub.challenge"] === "string"
  )
    res.type("text").send(q["hub.challenge"]);
  else res.sendStatus(403);
});
webhook.post(
  "/",
  express.raw({ type: () => true, limit: "2mb", inflate: false }),
  async (req, res) => {
    if (
      !verify(req.body, req.get("X-Hub-Signature-256"), env.META_APP_SECRET)
    ) {
      if (env.DEMO_MODE) console.warn("Demo webhook invalid signature");
      return void res.sendStatus(401);
    }
    let input: unknown;
    try {
      input = JSON.parse(req.body.toString("utf8"));
    } catch {
      return void res.sendStatus(400);
    }
    await ingest(input);
    res.sendStatus(200);
    void track(dispatch()).catch(() => console.error("Dispatch failed"));
  },
);

// Replay only after staff have verified and corrected the identity binding.
// Keep the original dedup record if validation or processing fails.
export async function replayConflict(bakery: string, id: string) {
  return transaction(async (db) => {
    const b = (
      await db.query<Bakery>(
        `SELECT *,to_char(now() AT TIME ZONE timezone,'YYYY-MM-DD') AS today,to_char((now() AT TIME ZONE timezone)::date+lead_days,'YYYY-MM-DD') AS earliest FROM bakeries WHERE id=$1 AND is_active FOR UPDATE`,
        [bakery],
      )
    ).rows[0];
    if (!b) return false;
    const conflict = (
      await db.query(
        "SELECT message FROM identity_conflicts WHERE bakery_id=$1 AND id=$2 AND dry_run=$3 FOR UPDATE",
        [bakery, id, env.DRY_RUN],
      )
    ).rows[0];
    if (!conflict) return false;
    const m = message.parse(conflict.message);
    if (
      Date.now() - Number(m.timestamp) * 1000 >= 86400000 &&
      !/^stop$/i.test(content(m))
    )
      return false;
    const customers = await db.query(
      "SELECT id FROM customers WHERE bakery_id=$1 AND (wa_phone=$2 OR bsuid=$3) FOR UPDATE",
      [bakery, m.from, m.from_user_id],
    );
    if (customers.rowCount !== 1) return false;
    await db.query(
      "DELETE FROM webhook_events WHERE bakery_id=$1 AND wamid=$2",
      [bakery, m.id],
    );
    await receive(db, b, m);
    await db.query("DELETE FROM identity_conflicts WHERE id=$1", [id]);
    return true;
  });
}
