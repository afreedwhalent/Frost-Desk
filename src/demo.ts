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

// Keep only the latest diagnostic in memory, scoped to its specific send.
// Never publish provider text in logs or on the public health endpoint.
let failure: { id: string; detail: string } | undefined;
export function rememberFailure(id: string, detail: string) {
  const safe = detail
    .replace(/https?:\/\/\S+|[\w.+-]+@[\w.-]+|[\w-]{32,}|\d{5,}/gi, "[hidden]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 360);
  failure = { id, detail: safe };
}
export function failureFor(id?: string) {
  return id && failure?.id === id ? failure.detail : undefined;
}
export let demoAccountIssue = "";
export function healthAdvice(error: {
  error_description?: unknown;
  possible_solution?: unknown;
}) {
  return [error.error_description, error.possible_solution]
    .filter((v) => typeof v === "string")
    .join(" ")
    .replace(/https?:\/\/\S+|[\w.+-]+@[\w.-]+|[\w-]{32,}|[+\d]+/gi, "[hidden]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 550);
}
export async function checkMessagingHealth() {
  try {
    const res = await fetch(
      `https://graph.facebook.com/${env.WA_API_VERSION}/${demoSender}?fields=health_status`,
      {
        headers: { Authorization: "Bearer " + env.WA_TOKEN },
        redirect: "error",
        signal: AbortSignal.timeout(8000),
      },
    );
    const body = await res.json();
    const health = body?.health_status;
    const status = (v: unknown) =>
      ["AVAILABLE", "LIMITED", "BLOCKED", "PARTIALLY_AVAILABLE"].includes(
        String(v),
      )
        ? String(v)
        : "UNKNOWN";
    console.info(
      "Demo health",
      res.status,
      status(health?.can_send_message),
      Number.isInteger(body?.error?.code) ? body.error.code : 0,
    );
    if (Array.isArray(health?.entities))
      for (const entity of health.entities) {
        const label = [
          "PHONE_NUMBER",
          "WABA",
          "BUSINESS",
          "APP",
          "BUSINESS_ACCOUNT",
          "WHATSAPP_BUSINESS_ACCOUNT",
        ].includes(entity.entity_type)
          ? entity.entity_type
          : "OTHER";
        if (
          label === "WABA" &&
          entity.can_send_message === "BLOCKED" &&
          Array.isArray(entity.errors)
        ) {
          demoAccountIssue =
            "Meta blocked WhatsApp account messaging. " +
            entity.errors
              .slice(0, 3)
              .map(
                (err: {
                  error_code?: unknown;
                  error_description?: unknown;
                  possible_solution?: unknown;
                }) => {
                  const code = Number.isInteger(err.error_code)
                    ? err.error_code
                    : 0;
                  const advice = healthAdvice(err);
                  console.warn("Demo WABA guidance", code, advice);
                  return code + " " + advice;
                },
              )
              .join(" ");
        }
        console.info(
          "Demo entity",
          label,
          status(entity.can_send_message),
          Number.isInteger(entity.errors?.[0]?.error_code)
            ? entity.errors[0].error_code
            : 0,
        );
      }
  } catch {
    console.warn("Demo health unavailable");
  }
}
