import { expect, test, vi } from "vitest";
import { randomUUID } from "node:crypto";
const settings = {
  DATABASE_URL: "postgresql://localhost/frost",
  WA_VERIFY_TOKEN: randomUUID(),
  ADMIN_API_KEY: randomUUID(),
  META_APP_SECRET: randomUUID(),
  CRON_SECRET: randomUUID(),
};
for (const [name, value] of Object.entries(settings)) vi.stubEnv(name, value);
vi.stubEnv("DRY_RUN", "true");
const { readConfig } = await import("../src/config/env.js");
test("Render optional variables and copied dotenv values", () => {
  expect(
    readConfig({
      ...settings,
      RENDER: "true",
      NODE_ENV: "development",
      PORT: "10000",
      DRY_RUN: '"TRUE"',
      CRON_ENABLED: " ",
      WA_API_VERSION: "27.0",
      PRICES_INR: `'{"Vanilla":900}'`,
    }),
  ).toMatchObject({
    NODE_ENV: "production",
    PORT: 10000,
    DRY_RUN: true,
    CRON_ENABLED: false,
    WA_API_VERSION: "v27.0",
    PRICES_INR: { Vanilla: 900 },
  });
});
test("fail closed and only identify invalid settings", () => {
  const invalid = () =>
    readConfig({
      ...settings,
      DATABASE_URL: "private-secret",
      WA_TOKEN: "",
      DRY_RUN: "false",
      CRON_SECRET: "short",
    });
  expect(invalid).toThrow(/DATABASE_URL/);
  expect(invalid).toThrow(/CRON_SECRET/);
  expect(invalid).not.toThrow(/private-secret/);
  expect(() => readConfig({ ...settings, DRY_RUN: "false" })).toThrow(
    /WA_TOKEN/,
  );
});
