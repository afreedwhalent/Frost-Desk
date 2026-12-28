import "dotenv/config";
import { Client } from "pg";
import { randomInt } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import assert from "node:assert/strict";
if (process.env.DRY_RUN !== "true" || process.env.NODE_ENV !== "development")
  throw Error("Requires development dry run");
const db = new Client({ connectionString: process.env.DATABASE_URL });
if (
  !["localhost", "127.0.0.1", "::1"].includes(db.host) &&
  !db.host.startsWith("/")
)
  throw Error("Use a local PostgreSQL database for the demo");
await db.connect();
try {
  const [command, bakery, order] = process.argv.slice(2);
  if (command === "seed") {
    const phone = String(randomInt(100000000, 999999999));
    const result = await db.query(
      `INSERT INTO bakeries(name,phone_number_id,baker_group_number,upi_id,google_review_url,private_feedback_url)
VALUES('Frost Demo',$1,'910000000000','demo@upi','https://example.org/reviews','https://example.org/feedback') RETURNING id`,
      [phone],
    );
    console.log(result.rows[0].id, phone);
  } else if (command === "advance") {
    const result = await db.query(
      `UPDATE orders o SET delivered_at=now()-interval '4 hours',
occasion_date=(((now() AT TIME ZONE 'Asia/Kolkata')::date+14)-interval '4 years')::date
FROM bakeries b WHERE o.id=$1 AND o.bakery_id=$2 AND b.id=o.bakery_id AND b.name='Frost Demo' AND o.status='DELIVERED'`,
      [order, bakery],
    );
    assert.equal(result.rowCount, 1);
  } else if (command === "verify") {
    for (let i = 0; i < 50; i++) {
      const { rows } = await db.query(
        "SELECT template_name FROM outbound_messages WHERE bakery_id=$1 AND order_id=$2 AND dry_run AND status='SENT'",
        [bakery, order],
      );
      if (rows.length === 4) {
        assert.deepEqual(rows.map((r) => r.template_name).sort(), [
          "baker_alert_utility",
          "celebration_reminder_marketing",
          "order_confirmation_utility",
          "review_request_marketing",
        ]);
        console.log("Verified all four template sends in dry run.");
        break;
      }
      if (i === 49) throw Error("Missing dry-run templates");
      await wait(200);
    }
  } else throw Error("Unknown command");
} finally {
  await db.end();
}
