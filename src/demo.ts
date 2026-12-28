import { createHash } from "node:crypto";
import type { DB } from "./db.js";
import { env } from "./config/env.js";

// Only Meta's designated test sender, never a client's production number.
export const demoSender = "1455684507636478";
export function permitted(sender: string, recipient?: string | null) {
  return Boolean(
    env.DEMO_PHONE && sender === demoSender && recipient === env.DEMO_PHONE,
  );
}
export async function provisionDemo(db: DB) {
  const [bakery] = (
    await db.query(
      `INSERT INTO bakeries(name,phone_number_id,baker_group_number,upi_id,google_review_url,private_feedback_url,prices,lead_days,daily_limit,closed_days)
   VALUES ('Frost Bakery · Demo',$1,'0000000','disabled@invalid','https://example.invalid','https://example.invalid',
   '{"Chocolate":900,"Vanilla":700,"Red Velvet":1100}',1,10,'{0}')
   ON CONFLICT(phone_number_id) DO UPDATE SET name=excluded.name RETURNING id`,
      [demoSender],
    )
  ).rows;
  const hash = createHash("sha256").update(env.DEMO_ACCESS_KEY!).digest("hex");
  await db.query(
    `INSERT INTO operators(bakery_id,label,role,key_hash) VALUES($1,'Demo owner','owner',$2)
 ON CONFLICT (key_hash) DO NOTHING`,
    [bakery.id, hash],
  );
}

// Only fixed labels and numeric provider codes may enter diagnostic logs.
export async function checkDemoSender() {
  try {
    const response = await fetch(
      `https://graph.facebook.com/${env.WA_API_VERSION}/${demoSender}?fields=id`,
      {
        headers: { Authorization: "Bearer " + env.WA_TOKEN },
        redirect: "error",
        signal: AbortSignal.timeout(8000),
      },
    );
    const result = await response.json();
    console.info(
      "Demo sender lookup",
      response.ok && result?.id === demoSender ? "verified" : "unverified",
      response.status,
      Number.isInteger(result?.error?.code) ? result.error.code : 0,
    );
  } catch {
    console.warn("Demo sender lookup unavailable");
  }
}
