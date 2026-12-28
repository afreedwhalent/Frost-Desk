import { demoAccountIssue, failureFor } from "./demo.js";
import { queueDemoCheck } from "./demoCheck.js";
import { createHash, randomBytes } from "node:crypto";
import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { pool, transaction, type DB } from "./db.js";
import { prices } from "./config/env.js";
import { equal } from "./security/signature.js";
import { env } from "./config/env.js";
type Actor = { bakery: string; id?: string; role: "owner" | "staff" | "admin" };
const digest = (v: string) => createHash("sha256").update(v).digest("hex");
const phone = z.string().regex(/^\d{7,15}$/);
const https = z.url({ protocol: /^https$/ }).max(512);
const policy = z.strictObject({
  prices: prices.nullable(),
  lead_days: z.int().min(0).max(365),
  daily_limit: z.int().positive().max(10000).nullable(),
  closed_days: z.array(z.int().min(0).max(6)).max(6),
  support_number: phone,
  privacy_url: https,
});
const registration = policy.extend({
  name: z.string().trim().min(1).max(80),
  phone_number_id: z.string().regex(/^\d{1,30}$/),
  baker_group_number: phone,
  upi_id: z
    .string()
    .regex(/^[a-zA-Z0-9._-]+@[a-zA-Z0-9.-]+$/)
    .max(100),
  google_review_url: https,
  private_feedback_url: https,
});
async function audit(db: DB, a: Actor, action: string, subject?: string) {
  await db.query(
    "INSERT INTO activity(bakery_id,operator_id,action,subject) VALUES($1,$2,$3,$4)",
    [a.bakery, a.id, action, subject],
  );
}
export const management = Router();
management.post("/bakeries", async (req, res) => {
  const b = registration.parse(req.body);
  const id = await transaction(async (db) => {
    const result = await db.query(
      `INSERT INTO bakeries(name,phone_number_id,baker_group_number,upi_id,google_review_url,private_feedback_url,prices,lead_days,daily_limit,closed_days,support_number,privacy_url)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
      [
        b.name,
        b.phone_number_id,
        b.baker_group_number,
        b.upi_id,
        b.google_review_url,
        b.private_feedback_url,
        b.prices,
        b.lead_days,
        b.daily_limit,
        b.closed_days,
        b.support_number,
        b.privacy_url,
      ],
    );
    const bakery = result.rows[0].id;
    await audit(db, { bakery, role: "admin" }, "registered");
    return bakery;
  });
  res.status(201).json({ id });
});
management.get("/bakeries", async (_req, res) => {
  res.json(
    (await pool.query("SELECT id,name,is_active FROM bakeries ORDER BY name"))
      .rows,
  );
});
management.post("/operators", async (req, res) => {
  const b = z
    .strictObject({
      bakery_id: z.uuid(),
      label: z.string().trim().min(1).max(64),
      role: z.enum(["owner", "staff"]),
    })
    .parse(req.body);
  const key = randomBytes(32).toString("hex");
  const id = await transaction(async (db) => {
    const id = (
      await db.query(
        "INSERT INTO operators(bakery_id,label,role,key_hash) VALUES($1,$2,$3,$4) RETURNING id",
        [b.bakery_id, b.label, b.role, digest(key)],
      )
    ).rows[0].id;
    await audit(db, { bakery: b.bakery_id, role: "admin" }, "issued", id);
    return id;
  });
  res.status(201).json({ id, key });
});
management.get("/operators", async (req, res) => {
  res.json(
    (
      await pool.query(
        "SELECT id,label,role,revoked_at FROM operators WHERE bakery_id=$1",
        [z.uuid().parse(req.query.bakery_id)],
      )
    ).rows,
  );
});
management.delete("/operators/:id", async (req, res) => {
  const id = z.uuid().parse(req.params.id);
  const bakery = z.uuid().parse(req.query.bakery_id);
  const ok = await transaction(async (db) => {
    const found = await db.query(
      "UPDATE operators SET revoked_at=now() WHERE id=$1 AND bakery_id=$2 AND revoked_at IS NULL",
      [id, bakery],
    );
    if (found.rowCount)
      await audit(db, { bakery, role: "admin" }, "revoked", id);
    return found.rowCount;
  });
  res.sendStatus(ok ? 204 : 404);
});
management.get("/monitor", async (_req, res) => {
  res.json(
    (
      await pool.query(`SELECT
 (SELECT count(*) FROM webhook_inbox WHERE attempts>=5) AS dead_letters,
 (SELECT count(*) FROM identity_conflicts) AS identity_conflicts,
 (SELECT count(*) FROM outbound_messages WHERE status='PENDING' AND created_at<now()-interval '10 minutes') AS delayed,
 (SELECT count(*) FROM outbound_messages WHERE (status='FAILED' OR delivery_status='failed') AND created_at>now()-interval '24 hours') AS failures_24h`)
    ).rows[0],
  );
});
management.get("/issues", async (req, res) => {
  const bakery = z.uuid().parse(req.query.bakery_id);
  res.json(
    (
      await pool.query(
        `SELECT id,'delivery' AS kind,coalesce(error_code,delivery_status) AS reason,created_at FROM outbound_messages WHERE bakery_id=$1 AND (status='FAILED' OR delivery_status='failed')
 UNION ALL SELECT id,'identity','conflict',created_at FROM identity_conflicts WHERE bakery_id=$1
 ORDER BY created_at DESC LIMIT 100`,
        [bakery],
      )
    ).rows,
  );
});

const status = z.enum([
  "PENDING_ADVANCE",
  "CONFIRMED",
  "DELIVERED",
  "CANCELLED",
]);
const transition = z.strictObject({
  bakery_id: z.uuid().optional(),
  status,
  payment_reference: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9-]{6,64}$/)
    .optional(),
  received_inr: z.number().positive().max(2000000).multipleOf(0.01).optional(),
});
export const changeOrder: RequestHandler = async (req, res) => {
  const id = z.uuid().parse(req.params.id);
  const q = transition.parse(req.body);
  if (env.DEMO_MODE && q.status === "CONFIRMED") {
    if (q.received_inr !== undefined || q.payment_reference !== undefined)
      return void res.sendStatus(400);
    q.payment_reference = "DEMO-" + id;
  }
  const a: Actor = res.locals.actor ?? {
    bakery: z.uuid().parse(q.bakery_id),
    role: "admin",
  };
  if (
    (q.bakery_id && a.bakery !== q.bakery_id) ||
    (a.role === "staff" && q.status !== "DELIVERED")
  )
    return void res.sendStatus(403);
  const result = await transaction(async (db) => {
    const order = (
      await db.query(
        "SELECT * FROM orders WHERE id=$1 AND bakery_id=$2 FOR UPDATE",
        [id, a.bakery],
      )
    ).rows[0];
    if (!order) return;
    if (order.status === q.status) return order;
    if (q.status === "CONFIRMED") {
      if (
        order.status !== "PENDING_ADVANCE" ||
        !q.payment_reference ||
        (!env.DEMO_MODE && q.received_inr !== Number(order.advance_amount_inr))
      )
        return;
    } else if (q.status === "DELIVERED") {
      if (order.status !== "CONFIRMED") return;
    } else if (
      q.status !== "CANCELLED" ||
      !["CONFIRMED", "PENDING_ADVANCE"].includes(order.status)
    )
      return;
    const updated = await db.query(
      `UPDATE orders SET status=$3,delivered_at=CASE WHEN $3='DELIVERED' THEN now() ELSE delivered_at END,
 payment_reference=CASE WHEN $3='CONFIRMED' THEN $4 ELSE payment_reference END,verified_at=CASE WHEN $3='CONFIRMED' THEN now() ELSE verified_at END
 WHERE id=$1 AND bakery_id=$2 RETURNING id,status,advance_amount_inr,delivered_at`,
      [id, a.bakery, q.status, q.payment_reference],
    );
    await audit(db, a, q.status, id);
    return updated.rows[0];
  });
  if (!result)
    return void res.status(409).json({
      error: "Check order status, bank reference and exact advance amount.",
    });
  res.json({
    id,
    status: result.status,
    advance_amount_inr: result.advance_amount_inr,
    delivered_at: result.delivered_at,
  });
};

export const shop = Router();
shop.use(async (req, res, next) => {
  const key = req.get("authorization")?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
  if (env.DEMO_MODE && (!key || !equal(key, env.DEMO_ACCESS_KEY!)))
    return void res.sendStatus(401);
  if (!key || equal(key, env.ADMIN_API_KEY)) return void res.sendStatus(401);
  const a = (
    await pool.query(
      `SELECT o.id,o.role,o.bakery_id AS bakery,b.name FROM operators o JOIN bakeries b ON o.bakery_id=b.id WHERE b.is_active AND o.key_hash=$1 AND o.revoked_at IS NULL`,
      [digest(key)],
    )
  ).rows[0];
  if (!a) return void res.sendStatus(401);
  res.locals.actor = a;
  next();
});
if (env.DEMO_MODE)
  shop.post("/demo-check", async (req, res) => {
    const a = res.locals.actor;
    if (a.role !== "owner") return void res.sendStatus(403);
    z.strictObject({}).parse(req.body);
    res.json({ queued: await queueDemoCheck(a.bakery) });
  });
shop.patch("/orders/:id/status", changeOrder);
shop.get("/orders", async (req, res) => {
  const q = z
    .strictObject({
      status: status.optional(),
      offset: z.coerce.number().int().nonnegative().default(0),
    })
    .parse(req.query);
  const a = res.locals.actor;
  const orders = (
    await pool.query(
      `SELECT o.id,o.status,o.flavor,o.weight_kg,o.is_eggless,o.occasion,o.delivery_date::text,o.delivery_slot,o.fulfillment,o.inscription,
 o.estimated_price_inr,o.advance_amount_inr,o.discount_inr,o.rating,coalesce(c.wa_phone,c.bsuid) AS contact
 FROM orders o JOIN customers c ON o.customer_id=c.id AND c.bakery_id=o.bakery_id
 WHERE o.bakery_id=$1 AND ($2::text IS NULL OR o.status=$2) ORDER BY o.created_at DESC,o.id LIMIT 50 OFFSET $3`,
      [a.bakery, q.status, q.offset],
    )
  ).rows;
  const latest = env.DEMO_MODE
    ? (
        await pool.query(
          `SELECT id,status,delivery_status,error_code FROM outbound_messages WHERE bakery_id=$1 AND payload->>'to'=$2 ORDER BY created_at DESC LIMIT 1`,
          [a.bakery, env.DEMO_PHONE],
        )
      ).rows[0]
    : undefined;
  res.json({
    accountIssue: env.DEMO_MODE ? demoAccountIssue : undefined,
    latest: latest ? { ...latest, detail: failureFor(latest.id) } : undefined,
    name: a.name,
    role: a.role,
    orders,
    demo: env.DEMO_MODE,
    paired: Boolean(env.DEMO_PHONE),
    dryRun: env.DRY_RUN,
  });
});
shop.get("/activity", async (_req, res) => {
  const a = res.locals.actor;
  if (a.role !== "owner") return void res.sendStatus(403);
  res.json(
    (
      await pool.query(
        `SELECT ac.action,ac.subject,ac.created_at,o.label FROM activity ac LEFT JOIN operators o ON o.id=ac.operator_id WHERE ac.bakery_id=$1 ORDER BY ac.created_at DESC LIMIT 100`,
        [a.bakery],
      )
    ).rows,
  );
});
shop.put("/policy", async (req, res) => {
  const a = res.locals.actor;
  if (a.role !== "owner") return void res.sendStatus(403);
  const p = policy.parse(req.body);
  await transaction(async (db) => {
    await db.query(
      "UPDATE bakeries SET prices=$2,lead_days=$3,daily_limit=$4,closed_days=$5,support_number=$6,privacy_url=$7 WHERE id=$1",
      [
        a.bakery,
        p.prices,
        p.lead_days,
        p.daily_limit,
        p.closed_days,
        p.support_number,
        p.privacy_url,
      ],
    );
    await audit(db, a, "policy");
  });
  res.sendStatus(204);
});
