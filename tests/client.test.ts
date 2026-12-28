import { randomUUID } from "node:crypto";
import { vi, test, expect, afterEach } from "vitest";
import type { Payload } from "../src/whatsapp/types.js";
vi.mock("node:timers/promises", () => ({ setTimeout: vi.fn(async () => {}) }));
for (const k of [
  "WA_TOKEN",
  "WA_VERIFY_TOKEN",
  "CRON_SECRET",
  "ADMIN_API_KEY",
  "META_APP_SECRET",
])
  vi.stubEnv(k, randomUUID());
vi.stubEnv("DATABASE_URL", "postgresql://localhost/test");
vi.stubEnv("DRY_RUN", "false");
vi.stubEnv("WA_API_VERSION", "v28.0");
const { send } = await import("../src/whatsapp/client.js");
const payload: Payload = {
  messaging_product: "whatsapp",
  type: "text",
  to: "12345678",
  text: { body: "Hello" },
};
afterEach(() => {
  vi.unstubAllGlobals();
});
test.each([190, 131047, 132001, 131049, 131066])(
  "permanent code %i wins over HTTP 500",
  async (code) => {
    const mock = vi.fn(async () =>
      Response.json({ error: { code } }, { status: 500 }),
    );
    vi.stubGlobal("fetch", mock);
    expect(await send("123", payload, new Date())).toEqual({
      error: String(code),
    });
    expect(mock).toHaveBeenCalledTimes(1);
  },
);
test("ambiguous timeout must not trigger another send", async () => {
  const mock = vi
    .fn()
    .mockRejectedValue(new DOMException("timeout", "TimeoutError"));
  vi.stubGlobal("fetch", mock);
  expect(await send("123", payload, new Date())).toEqual({
    error: "UNKNOWN_OUTCOME",
  });
  expect(mock).toHaveBeenCalledTimes(1);
});
test.each([429, 503])(
  "returns transient %i to the durable worker",
  async (status) => {
    const mock = vi.fn(async () => new Response(null, { status }));
    vi.stubGlobal("fetch", mock);
    expect(await send("123", payload, new Date())).toEqual({
      error: String(status),
      transient: true,
    });
    expect(mock).toHaveBeenCalledTimes(1);
    expect(mock.mock.calls[0]).toContain(
      "https://graph.facebook.com/v28.0/123/messages",
    );
  },
);
test("only retries provable connection failures", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockRejectedValue(
        new TypeError("failed", { cause: { code: "ECONNREFUSED" } }),
      ),
  );
  expect(await send("123", payload, new Date())).toEqual({
    error: "CONNECT",
    transient: true,
  });
});
