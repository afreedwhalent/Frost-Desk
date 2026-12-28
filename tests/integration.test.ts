import { test, expect, afterAll, vi } from "vitest";
import { createHmac, randomUUID } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import { Pool } from "pg";
import "dotenv/config";
const url = process.env.TEST_DATABASE_URL;
const schema = "test_" + randomUUID().replaceAll("-", "");
const root = new Pool({ connectionString: url });
let server: Server, base: string, db: Pool, bakery: string, other: string;
const secret = randomUUID(),
  admin = randomUUID(),
  cron = randomUUID();
const headers = { "Content-Type": "application/json" };
function post(path: string, data: unknown, key = admin) {
  return fetch(base + path, {
    method: path.endsWith("/status") ? "PATCH" : "POST",
    headers: { ...headers, authorization: "Bearer " + key },
    body: JSON.stringify(data),
  });
}
function event(body: string, phone = "101", id = randomUUID()) {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        changes: [
          {
            field: "messages",
            value: {
              metadata: { phone_number_id: phone },
              messages: [
                {
                  id,
                  type: "text",
                  timestamp: String(Math.floor(Date.now() / 1000)),
                  from_user_id: "IN.example",
                  text: { body },
                },
              ],
            },
          },
        ],
      },
    ],
  };
}
test.skipIf(!url)(
  "PostgreSQL • signed intake through delivery and both schedules",
  async () => {
    await root.query("CREATE SCHEMA " + schema);
    const u = new URL(url!);
    u.searchParams.set("options", "-c search_path=" + schema);
    Object.assign(process.env, {
      NODE_ENV: "test",
      DATABASE_URL: u.href,
      META_APP_SECRET: secret,
      ADMIN_API_KEY: admin,
      CRON_SECRET: cron,
      WA_VERIFY_TOKEN: randomUUID(),
      DRY_RUN: "true",
      PRICES_INR: '{"Vanilla":800}',
    });
    db = (await import("../src/db.js")).pool;
    expect((await db.query("select current_schema() AS s")).rows[0].s).toBe(
      schema,
    );
    const { migrate } = await import("../src/schema.js");
    await Promise.all([migrate(), migrate()]);
    const { app } = await import("../src/index.js");
    const { schedule } = await import("../src/jobs/reviewAndCelebration.js");
    const { drain, send, retryable } =
      await import("../src/whatsapp/client.js");
    for (const code of [190, 131047, 132001, 131049, 131066])
      expect(retryable(500, code)).toBe(false);
    expect(retryable(429)).toBe(true);
    expect(retryable(503)).toBe(true);
    expect(retryable(403)).toBe(false);
    expect(
      await send(
        "101",
        {
          messaging_product: "whatsapp",
          type: "text",
          to: "123",
          text: { body: "hi" },
        },
        new Date(Date.now() - 86400000),
      ),
    ).toEqual({ error: "WINDOW_CLOSED" });
    server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const addr = server.address();
    if (!addr || typeof addr === "string") throw Error();
    base = "http://127.0.0.1:" + addr.port;
    const ids =
      await db.query(`insert into bakeries(name,phone_number_id,baker_group_number,upi_id,google_review_url,private_feedback_url)
 select 'Test',p,'919999999999','test@upi','https://example.org/public','https://example.org/private' from unnest(array['101','102']) p returning id`);
    bakery = ids.rows[0].id;
    other = ids.rows[1].id;
    expect((await fetch(base + "/health")).ok).toBe(true);
    await expect(
      (
        await fetch(
          base +
            "/webhook?hub.mode=subscribe&hub.verify_token=" +
            process.env.WA_VERIFY_TOKEN +
            "&hub.challenge=42",
        )
      ).text(),
    ).resolves.toBe("42");
    expect((await post("/cron/review", {})).status).toBe(401);
    const body = JSON.stringify(event("start"));
    const signed = (mac: string) =>
      fetch(base + "/webhook", {
        method: "POST",
        body,
        headers: { ...headers, "X-Hub-Signature-256": mac },
      });
    expect((await signed("bad")).status).toBe(401);
    const sign =
      "sha256=" + createHmac("sha256", secret).update(body).digest("hex");
    for (const response of await Promise.all([signed(sign), signed(sign)]))
      expect(response.status).toBe(200);
    const simulate = async (data: unknown) =>
      expect((await post("/admin/simulate-webhook", data)).status).toBe(200);
    await simulate(event("start", "102"));
    for (const value of [
      "Birthday",
      "Vanilla",
      "1",
      "No",
      "2099-01-05",
      "skip",
      "skip",
    ])
      await simulate(event(value));
    const confirm = event("Confirm + updates");
    await Promise.all([simulate(confirm), simulate(confirm)]);
    expect((await db.query("SELECT * FROM customers")).rowCount).toBe(2);
    const orders = await db.query("SELECT * FROM orders");
    expect(orders.rowCount).toBe(1);
    for (const path of ["/privacy", "/terms", "/data-deletion"]) {
      const page = await fetch(base + path, { redirect: "error" });
      expect(page.status).toBe(200);
      expect(page.headers.get("content-type")).toContain("text/html");
      const html = await page.text();
      expect(html).toContain("mailto:");
      expect(html).toContain("Frost Desk");
    }
    const dashboard = await fetch(base + "/");
    expect(dashboard.ok).toBe(true);
    expect(dashboard.headers.get("content-security-policy")).toContain(
      "frame-ancestors 'none'",
    );
    const issue = async (role: string, bakery_id = bakery) => {
      const result = await post("/admin/operators", {
        bakery_id,
        label: "test",
        role,
      });
      expect(result.status).toBe(201);
      return result.json();
    };
    const staff = await issue("staff"),
      owner = await issue("owner"),
      stranger = await issue("owner", other);
    const view = (key: string) =>
      fetch(base + "/shop/orders", {
        headers: { authorization: "Bearer " + key },
      });
    expect((await view(admin)).status).toBe(401);
    expect((await (await view(staff.key)).json()).orders).toHaveLength(1);
    expect((await (await view(stranger.key)).json()).orders).toHaveLength(0);
    const path = "/shop/orders/" + orders.rows[0].id + "/status";
    const payment = {
      status: "CONFIRMED",
      payment_reference: "TESTPAY001",
      received_inr: 400,
    };
    expect((await post(path, payment, staff.key)).status).toBe(403);
    expect((await post(path, payment, stranger.key)).status).toBe(409);
    expect(
      (await post(path, { ...payment, received_inr: 1 }, owner.key)).status,
    ).toBe(409);
    expect((await post(path, payment, owner.key)).ok).toBe(true);
    expect(
      (
        await fetch(
          base + "/admin/operators/" + owner.id + "?bakery_id=" + bakery,
          { method: "DELETE", headers: { authorization: "Bearer " + admin } },
        )
      ).status,
    ).toBe(204);
    expect((await view(owner.key)).status).toBe(401);
    const { checkMode } = await import("../src/schema.js");
    const client = await db.connect();
    try {
      await expect(checkMode(client, false)).rejects.toMatchObject({
        code: "DATABASE_MODE_MISMATCH",
      });
    } finally {
      client.release();
    }
    const patch = (status: string, id = bakery) =>
      post("/admin/orders/" + orders.rows[0].id + "/status", {
        status,
        ...(status === "CONFIRMED"
          ? { payment_reference: "TESTPAY001", received_inr: 400 }
          : {}),
        bakery_id: id,
      });
    expect((await patch("CONFIRMED", other)).status).toBe(409);
    expect((await patch("CONFIRMED")).ok).toBe(true);
    expect((await patch("DELIVERED")).ok).toBe(true);
    const records = async () =>
      (await db.query("SELECT * FROM outbound_messages ORDER BY created_at"))
        .rows;
    const cards = (await records()).filter((r) => r.order_id);
    expect(cards).toHaveLength(2);
    expect(JSON.stringify(cards)).toContain(
      "upi://pay?pa=test%40upi&pn=Test&am=400&cu=INR",
    );
    await db.query("UPDATE orders SET delivered_at='2099-01-05 00:00:00+00'");
    expect(await schedule("review", new Date("2099-01-05T02:59:59Z"))).toBe(0);
    const due = () => schedule("review", new Date("2099-01-05T03:00:00Z"));
    expect((await Promise.all([due(), due()])).sort()).toEqual([0, 1]);
    await drain();
    expect(await due()).toBe(0);
    for (const [rating, path] of [
      ["2", "private"],
      ["5", "public"],
    ]) {
      await simulate(event(rating));
      expect((await records()).at(-1).payload.text.body).toContain(
        "example.org/" + path,
      );
    }
    expect(
      await schedule("celebration", new Date("2099-12-21T18:29:59Z")),
    ).toBe(0);
    const remind = () =>
      schedule("celebration", new Date("2099-12-21T18:30:00Z"));
    expect((await Promise.all([remind(), remind()])).sort()).toEqual([0, 1]);
    await drain();
    expect(await remind()).toBe(0);
    expect(
      (await db.query("select reminder_sent_for_year from orders")).rows[0]
        .reminder_sent_for_year,
    ).toBe(2099);
    // A late reminder is caught up once, even when two schedulers race.
    const late = () =>
      schedule("celebration", new Date("2100-12-24T04:30:00Z"));
    expect((await Promise.all([late(), late()])).sort()).toEqual([0, 1]);
    await drain();
    expect(await late()).toBe(0);

    // Stale interactive choices cannot confirm a new draft.
    await simulate(event("restart"));
    const prompt = (await records()).at(-1).payload.interactive.action
      .buttons[0].reply.id;
    const tap = async (id: string) => {
      const e = event("");
      Object.assign(e.entry[0].changes[0].value.messages[0], {
        type: "interactive",
        interactive: { button_reply: { id } },
      });
      await simulate(e);
    };
    await tap(prompt);
    await simulate(event("Vanilla"));
    const state = async () =>
      (
        await db.query("SELECT state FROM conversations WHERE bakery_id=$1", [
          bakery,
        ])
      ).rows[0].state;
    await tap(prompt);
    expect((await records()).at(-1).payload.text.body).toContain("expired");
    await simulate(event("3"));
    await simulate(event("RATE 2"));
    expect((await records()).at(-1).payload.text.body).toContain(
      "example.org/private",
    );
    expect(await state()).toBe("AWAITING_WEIGHT");
    await simulate(event("3 kg"));
    expect(await state()).toBe("AWAITING_EGGLESS");
    await simulate(event("cancel"));

    const receipt = async (status: string, timestamp: string) => {
      const e = event("");
      Object.assign(e.entry[0].changes[0].value, {
        messages: [],
        statuses: [{ id: cards[0].wamid, status, timestamp }],
      });
      await simulate(e);
    };
    await receipt("read", "200");
    await receipt("sent", "100");
    await receipt("delivered", "201");
    const lookup = async (id: string) =>
      (await db.query("SELECT * FROM outbound_messages WHERE id=$1", [id]))
        .rows[0];
    expect((await lookup(cards[0].id)).delivery_status).toBe("read");

    // Crash before dispatch is reclaimable. Crash during dispatch is uncertain.
    const queued = async (key: string, started: boolean) => {
      const result = await db.query(
        `INSERT INTO outbound_messages(bakery_id,customer_id,idempotency_key,payload,message_type,dry_run,claimed_at,started_at)
      SELECT bakery_id,customer_id,$1,payload,message_type,true,now()-interval '5 minutes',CASE WHEN $2 THEN now()-interval '5 minutes' END FROM outbound_messages WHERE id=$3 RETURNING id`,
        [key, started, cards[0].id],
      );
      return result.rows[0].id;
    };
    const safe = await queued("safe", false),
      uncertain = await queued("unknown", true);
    await drain();
    expect((await lookup(safe)).status).toBe("SENT");
    expect((await lookup(uncertain)).error_code).toBe("UNKNOWN_OUTCOME");
    const reconcile = () =>
      post("/admin/outbound/" + uncertain + "/reconcile", {
        bakery_id: bakery,
        expected_error: "UNKNOWN_OUTCOME",
        outcome: "verified_not_sent",
      });
    expect(
      (await Promise.all([reconcile(), reconcile()]))
        .map((r) => r.status)
        .sort(),
    ).toEqual([200, 409]);
    await drain();
    expect((await lookup(uncertain)).status).toBe("SENT");

    // Keep unresolved identity conflicts recoverable, never merge automatically.
    await db.query(
      "INSERT INTO customers(bakery_id,wa_phone) VALUES($1,'912345678901')",
      [bakery],
    );
    const conflict = event("restart");
    Object.assign(conflict.entry[0].changes[0].value.messages[0], {
      from: "912345678901",
    });
    await simulate(conflict);
    const conflictId = (await db.query("SELECT id FROM identity_conflicts"))
      .rows[0].id;
    const replay = () =>
      post("/admin/identity-conflicts/" + conflictId + "/replay", {
        bakery_id: bakery,
      });
    expect((await replay()).status).toBe(409);
    await db.query(
      "UPDATE customers SET wa_phone='912345678902' WHERE wa_phone='912345678901'",
    );
    expect((await replay()).status).toBe(200);
    expect(await state()).toBe("AWAITING_OCCASION");
    expect((await replay()).status).toBe(409);
    await drain();
    // Run the durable retry path with a stubbed Graph transport. No outbound HTTP.
    const { env } = await import("../src/config/env.js");
    const graph = vi.fn(async () => new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", graph);
    try {
      env.DRY_RUN = false;
      const transient = await queued("transient", false);
      await db.query(
        "UPDATE outbound_messages SET dry_run=false,claimed_at=NULL WHERE id=$1",
        [transient],
      );
      for (let i = 1; i <= 6; i++) {
        await drain();
        const failed = await lookup(transient);
        expect(failed.attempts).toBe(i);
        expect(failed.status).toBe(i === 6 ? "FAILED" : "PENDING");
        await db.query(
          "UPDATE outbound_messages SET available_at=now() WHERE id=$1",
          [transient],
        );
      }
      await drain();
      expect(graph).toHaveBeenCalledTimes(6);
    } finally {
      env.DRY_RUN = true;
      vi.unstubAllGlobals();
    }
    // Queue marketing before STOP but do not send it.
    expect(
      await schedule("celebration", new Date("2101-12-22T04:30:00Z")),
    ).toBe(1);
    await simulate(event("STOP"));
    expect(
      (
        await db.query(
          "SELECT error_code FROM outbound_messages WHERE reminder_year=2101",
        )
      ).rows[0].error_code,
    ).toBe("OPTED_OUT");
    await db.query(
      "INSERT INTO webhook_inbox(bakery_id,body,dry_run) VALUES($1,'{}',true)",
      [bakery],
    );
    const { processInbox } = await import("../src/routes/webhook.js");
    await processInbox();
    await processInbox();
    expect(
      (
        await db.query(
          "SELECT attempts,available_at>now() AS delayed FROM webhook_inbox",
        )
      ).rows,
    ).toEqual([{ attempts: 1, delayed: true }]);

    expect(
      await schedule("celebration", new Date("2100-12-22T04:30:00Z")),
    ).toBe(0);
    expect((await post("/cron/review", {}, cron)).ok).toBe(true);
    await drain();
  },
  20000,
);
afterAll(async () => {
  server?.close();
  await db?.end();
  if (url) await root.query("DROP SCHEMA IF EXISTS " + schema + " CASCADE");
  await root.end();
});
