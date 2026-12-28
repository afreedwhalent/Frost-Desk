import { env } from "./config/env.js";
import { transaction } from "./db.js";
import { demoSender } from "./demo.js";
import { enqueue } from "./whatsapp/client.js";
import { say } from "./whatsapp/types.js";

// The caller cannot supply a recipient or any message content.
export async function queueDemoCheck(bakery?: string, once = false) {
  const to = env.DEMO_PHONE;
  if (!env.DEMO_MODE || !to) return false;
  return transaction(async (db) => {
    const [customer] = (
      await db.query(
        `SELECT c.bakery_id,c.id FROM customers c JOIN bakeries b ON c.bakery_id=b.id
 WHERE b.phone_number_id=$1 AND c.wa_phone=$2 AND b.is_active AND c.last_inbound_at>now()-interval '24 hours'
 AND ($3::uuid IS NULL OR b.id=$3) FOR UPDATE OF c`,
        [demoSender, to, bakery ?? null],
      )
    ).rows;
    if (!customer) return false;
    const bucket = Math.floor(Date.now() / 60000);
    return enqueue(
      db,
      { bakery: customer.bakery_id, customer: customer.id, to },
      "demo-check:" + (once ? "initial" : bucket),
      say(
        "Frost Desk demo connection confirmed. Reply RESTART to try a cake order. No payment required.",
      ),
    );
  });
}
