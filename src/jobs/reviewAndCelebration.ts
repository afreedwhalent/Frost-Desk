import { track } from "../background.js";
import cron from "node-cron";
import { transaction } from "../db.js";
import { enqueue, drain } from "../whatsapp/client.js";
import { template } from "../whatsapp/types.js";
export type Job = "review" | "celebration";
type Due = {
  bakery: string;
  customer: string;
  to: string;
  order: string;
  occasion: string;
  flavor: string;
  year: number;
  target: string;
  name: string;
};
export function schedule(job: Job, now = new Date()) {
  const review = job === "review";
  const predicate = review
    ? `o.delivered_at <= $1::timestamptz - interval '3 hours' AND o.review_sent_at IS NULL`
    : `o.occasion_date<target-14 AND ((to_char(o.occasion_date,'MM-DD')=to_char(target,'MM-DD')) OR
 (to_char(o.occasion_date,'MM-DD')='02-29' AND to_char(target,'MM-DD')='02-28' AND extract(day from target+1)=1))
 AND o.reminder_sent_for_year IS DISTINCT FROM extract(year from (target-14))::int`;
  return transaction(async (db) => {
    const { rows } = await db.query<Due>(
      `
 WITH dates AS (SELECT ($1::timestamptz AT TIME ZONE 'Asia/Kolkata')::date AS local_day)
 SELECT o.id AS "order",o.bakery_id AS bakery,o.customer_id AS customer,coalesce(c.wa_phone,c.bsuid) AS "to",
 o.occasion,o.flavor,b.name,to_char(target,'YYYY-MM-DD') AS target,extract(year from (target-14))::int AS year
 FROM orders o JOIN customers c ON c.id=o.customer_id AND c.bakery_id=o.bakery_id
 JOIN bakeries b ON b.id=o.bakery_id CROSS JOIN dates CROSS JOIN LATERAL (SELECT local_day+n AS target FROM generate_series(${review ? 14 : 11},14) AS days(n)) d
 WHERE o.status='DELIVERED' AND b.is_active AND c.marketing_opt_in AND ${predicate} ORDER BY o.created_at DESC,o.id
 FOR UPDATE OF o`,
      [now],
    );
    let queued = 0;
    for (const r of rows) {
      const body = review
        ? template("review_request_marketing", r.name, r.flavor)
        : template(
            "celebration_reminder_marketing",
            r.occasion,
            r.flavor,
            r.name,
          );
      const key = review
        ? "review:" + r.order
        : ["celebration", r.customer, r.occasion.toLowerCase(), r.target].join(
            ":",
          );
      if (
        await enqueue(
          db,
          r,
          key,
          body,
          review ? undefined : r.year,
          review ? undefined : r.target,
        )
      )
        queued++;
    }
    return queued;
  });
}
export function register() {
  const task = (expression: string, job: Job) =>
    cron.schedule(
      expression,
      () =>
        track(
          (async () => {
            try {
              await schedule(job);
              await drain();
            } catch {
              console.error("Job failed", job);
            }
          })(),
        ),
      { timezone: "Asia/Kolkata", noOverlap: true },
    );
  return [task("*/15 * * * *", "review"), task("0 10 * * *", "celebration")];
}
