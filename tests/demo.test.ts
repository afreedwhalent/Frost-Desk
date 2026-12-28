import { test, expect, vi } from "vitest";
import { randomUUID, randomBytes } from "node:crypto";
import { once } from "node:events";
const url = process.env.TEST_DATABASE_URL;
test.skipIf(!url)(
  "Demo isolates orders, restricts both directions and previews follow-ups without charging",
  async () => {
    const phone = "919999000111",
      sender = "1455684507636478",
      key = randomBytes(32).toString("hex");
    for (const [name, value] of Object.entries({
      NODE_ENV: "test",
      DATABASE_URL: url!,
      DEMO_MODE: "true",
      DEMO_PHONE: phone,
      DEMO_ACCESS_KEY: key,
      DRY_RUN: "false",
      CRON_ENABLED: "false",
      WA_TOKEN: randomUUID(),
      ADMIN_API_KEY: randomUUID(),
      WA_VERIFY_TOKEN: randomUUID(),
      META_APP_SECRET: randomUUID(),
      CRON_SECRET: randomUUID(),
    }))
      vi.stubEnv(name, value);
    const { pool, demoSchema } = await import("../src/db.js");
    const { migrate } = await import("../src/schema.js");
    const { app } = await import("../src/index.js");
    const { ingest, dispatch } = await import("../src/routes/webhook.js");
    const { send } = await import("../src/whatsapp/client.js");
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const addr = server.address();
    if (!addr || typeof addr === "string") throw Error("missing port");
    const http = globalThis.fetch;
    const calls: any[] = [];
    vi.stubGlobal("fetch", async (target: string, init: RequestInit) => {
      calls.push({ target, ...JSON.parse(String(init.body)) });
      return Response.json({ messages: [{ id: randomUUID() }] });
    });
    const chat = async (body: string, from = phone, id = sender) => {
      await ingest({
        object: "whatsapp_business_account",
        entry: [
          {
            changes: [
              {
                field: "messages",
                value: {
                  metadata: { phone_number_id: id },
                  messages: [
                    {
                      type: "text",
                      id: randomUUID(),
                      from,
                      timestamp: String(Math.floor(Date.now() / 1000)),
                      text: { body },
                    },
                  ],
                },
              },
            ],
          },
        ],
      });
      await dispatch();
    };
    try {
      await migrate();
      await migrate();
      expect(
        (await pool.query("select current_schema() as name")).rows[0].name,
      ).toBe(demoSchema);
      await chat("Hi", "912222222222");
      await chat("Hi", phone, "100");
      expect(calls).toHaveLength(0);
      expect(
        await send(
          sender,
          {
            messaging_product: "whatsapp",
            to: "912222222222",
            type: "text",
            text: { body: "test" },
          },
          new Date(),
        ),
      ).toEqual({ error: "DEMO_BLOCKED" });
      for (const answer of [
        "Hi",
        "Birthday",
        "Chocolate",
        "1",
        "Yes",
        "2030-05-20 morning",
        "Happy Birthday",
        "PICKUP",
        "Confirm + updates",
      ])
        await chat(answer);
      expect(calls).toHaveLength(10);
      expect(JSON.stringify(calls)).not.toContain("upi://");
      const shop = "http://127.0.0.1:" + addr.port + "/shop/orders";
      const headers = {
        Authorization: "Bearer " + key,
        "Content-Type": "application/json",
      };
      const result = await (await http(shop, { headers })).json();
      expect(result.demo).toBe(true);
      const order = result.orders[0];
      expect(Number(order.advance_amount_inr)).toBe(450);
      for (const status of ["CONFIRMED", "DELIVERED"])
        expect(
          (
            await http(shop + "/" + order.id + "/status", {
              headers,
              method: "PATCH",
              body: JSON.stringify({ status }),
            })
          ).ok,
        ).toBe(true);
      await chat("REVIEW");
      expect(calls.at(-1).text.body).toContain("Demo review");
      await chat("RATE 5");
      expect(calls.at(-1).text.body).toContain("saved");
      await chat("REMIND");
      expect(calls.at(-1).text.body).toContain("Demo reminder");
      await chat("STOP");
      await chat("REMIND");
      expect(calls.at(-1).text.body).toContain("SUBSCRIBE");
      expect(
        calls.every(
          (c) =>
            c.to === phone &&
            c.target.endsWith("/" + sender + "/messages") &&
            c.type !== "template",
        ),
      ).toBe(true);
      const endpoint = "http://127.0.0.1:" + addr.port + "/shop/demo-check";
      expect((await http(endpoint, { method: "POST" })).status).toBe(401);
      expect(
        (
          await http(endpoint, {
            method: "POST",
            headers,
            body: JSON.stringify({ to: "912222222222" }),
          })
        ).status,
      ).toBe(400);
      const check = async () =>
        (
          await (
            await http(endpoint, { method: "POST", headers, body: "{}" })
          ).json()
        ).queued;
      expect(await check()).toBe(true);
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const denied = vi.fn(async () =>
        Response.json(
          {
            error: {
              code: 10,
              error_subcode: 123,
              message: "No permission " + phone,
            },
          },
          { status: 403 },
        ),
      );
      vi.stubGlobal("fetch", denied);
      await dispatch();
      expect(denied).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(
        "Demo rejection",
        403,
        10,
        123,
        "permission",
      );
      expect(JSON.stringify(warn.mock.calls)).not.toContain(phone);
      const diagnostic = (await (await http(shop, { headers })).json()).latest;
      expect(diagnostic.detail).toContain("No permission");
      expect(diagnostic.detail).not.toContain(phone);
      warn.mockRestore();
      expect(
        (await (await http(shop, { headers })).json()).latest.error_code,
      ).toBe("10");
    } finally {
      server.close();
      vi.unstubAllGlobals();
      if (/^demo_test_[0-9a-f]{32}$/.test(demoSchema))
        await pool.query("DROP SCHEMA IF EXISTS " + demoSchema + " CASCADE");
      await pool.end();
      vi.unstubAllEnvs();
    }
  },
  20000,
);
test("account health advice removes provider links and account identifiers", async () => {
  for (const key of [
    "META_APP_SECRET",
    "ADMIN_API_KEY",
    "CRON_SECRET",
    "WA_VERIFY_TOKEN",
  ])
    vi.stubEnv(key, randomUUID());
  vi.stubEnv("DATABASE_URL", "postgresql://localhost/test");
  try {
    const { healthAdvice } = await import("../src/demo.js");
    expect(
      healthAdvice({
        error_description: "Account 12345 restricted",
        possible_solution: "Visit https://example.com/user",
      }),
    ).toBe("Account [hidden] restricted Visit [hidden]");
  } finally {
    vi.unstubAllEnvs();
  }
});
