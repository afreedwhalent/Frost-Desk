import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { env } from "../config/env.js";
import { pool } from "../db.js";
import { equal } from "../security/signature.js";
import { ingest, dispatch, replayConflict } from "./webhook.js";
import { schedule } from "../jobs/reviewAndCelebration.js";
import { drain, reconcile } from "../whatsapp/client.js";
function bearer(key: string): RequestHandler {
  return (req, res, next) => {
    if (equal(req.get("authorization") ?? "", "Bearer " + key)) next();
    else res.sendStatus(401);
  };
}
export const admin = Router(),
  jobs = Router();
admin.use(bearer(env.ADMIN_API_KEY));
jobs.use(bearer(env.CRON_SECRET));
const status = z.enum([
  "PENDING_ADVANCE",
  "CONFIRMED",
  "DELIVERED",
  "CANCELLED",
]);
admin.get("/orders", async (req, res) => {
  const q = z
    .strictObject({
      bakery_id: z.uuid().optional(),
      status: status.optional(),
      offset: z.coerce.number().int().nonnegative().default(0),
    })
    .parse(req.query);
  res.json(
    (
      await pool.query(
        "SELECT *,delivery_date::text,occasion_date::text FROM orders WHERE ($1::uuid IS NULL OR bakery_id=$1) AND ($2::text IS NULL OR status=$2) ORDER BY created_at DESC,id LIMIT 100 OFFSET $3",
        [q.bakery_id, q.status, q.offset],
      )
    ).rows,
  );
});
admin.patch("/orders/:id/status", async (req, res) => {
  const id = z.uuid().parse(req.params.id);
  const q = z.strictObject({ bakery_id: z.uuid(), status }).parse(req.body);
  const result = await pool.query(
    `UPDATE orders SET status=$3,delivered_at=CASE WHEN $3='DELIVERED' THEN coalesce(delivered_at,now()) ELSE delivered_at END
 WHERE id=$1 AND bakery_id=$2 AND (status=$3 OR (status='PENDING_ADVANCE' AND $3 IN ('CONFIRMED','CANCELLED')) OR (status='CONFIRMED' AND $3 IN ('DELIVERED','CANCELLED'))) RETURNING *`,
    [id, q.bakery_id, q.status],
  );
  if (result.rowCount) res.json(result.rows[0]);
  else res.sendStatus(409);
});
if (env.NODE_ENV !== "production" || env.DRY_RUN)
  admin.post("/simulate-webhook", async (req, res) => {
    if (!(await ingest(req.body))) return void res.sendStatus(400);
    await dispatch();
    res.sendStatus(200);
  });
for (const job of ["review", "celebration"] as const)
  jobs.post("/" + job, async (_req, res) => {
    const queued = await schedule(job);
    void drain().catch(() => console.error("Dispatch failed"));
    res.json({ queued });
  });
admin.post("/outbound/:id/reconcile", async (req, res) => {
  const id = z.uuid().parse(req.params.id);
  const q = z
    .discriminatedUnion("outcome", [
      z.strictObject({
        bakery_id: z.uuid(),
        expected_error: z.string().min(1),
        outcome: z.literal("accepted"),
        wamid: z.string().min(1).max(512),
      }),
      z.strictObject({
        bakery_id: z.uuid(),
        expected_error: z.string().min(1),
        outcome: z.literal("verified_not_sent"),
      }),
    ])
    .parse(req.body);
  const changed = await reconcile(
    q.bakery_id,
    id,
    q.expected_error,
    q.outcome === "accepted" ? q.wamid : undefined,
  );
  res.sendStatus(changed ? 200 : 409);
});
admin.post("/identity-conflicts/:id/replay", async (req, res) => {
  const { bakery_id } = z.strictObject({ bakery_id: z.uuid() }).parse(req.body);
  res.sendStatus(
    (await replayConflict(bakery_id, z.uuid().parse(req.params.id)))
      ? 200
      : 409,
  );
});
