import "dotenv/config";
import { z } from "zod";
const key = z.string().trim().min(16);
const flag = z.enum(["true", "false"]).transform((v) => v === "true");
export const prices = z
  .record(
    z.string().regex(/^[A-Za-z][A-Za-z -]{0,18}$/),
    z.int().min(100).max(100000),
  )
  .refine((v) => Object.keys(v).length >= 1 && Object.keys(v).length <= 10);
const schema = z
  .object({
    NODE_ENV: z
      .enum(["development", "production", "test"])
      .default("development"),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    META_APP_SECRET: key,
    WA_VERIFY_TOKEN: key,
    WA_TOKEN: z.string().trim().default(""),
    WA_API_VERSION: z
      .string()
      .regex(/^v\d+\.\d+$/)
      .refine((s) => Number(s.slice(1)) >= 27)
      .default("v27.0"),
    ADMIN_API_KEY: key,
    CRON_SECRET: key,
    DRY_RUN: flag.prefault("true"),
    CRON_ENABLED: flag.prefault("false"),
    PRICES_INR: z
      .string()
      .default('{"Chocolate":900,"Vanilla":700,"Red Velvet":1100}')
      .transform((s) => {
        try {
          return JSON.parse(s);
        } catch {
          return null;
        }
      })
      .pipe(prices),
  })
  .refine(
    (v) => v.DRY_RUN || v.WA_TOKEN.length >= 16,
    "WA_TOKEN required for live sends",
  )
  .refine(
    (v) =>
      new Set([
        v.ADMIN_API_KEY,
        v.CRON_SECRET,
        v.WA_VERIFY_TOKEN,
        v.META_APP_SECRET,
      ]).size === 4,
    "ADMIN_API_KEY, CRON_SECRET, WA_VERIFY_TOKEN and META_APP_SECRET must be distinct",
  );
export function readConfig(source: NodeJS.ProcessEnv) {
  const values: NodeJS.ProcessEnv = {};
  for (const name of Object.keys(schema.shape)) {
    let value = source[name]?.trim();
    if (
      value &&
      value.length >= 2 &&
      (value.startsWith("'") || value.startsWith('"')) &&
      value.endsWith(value[0])
    )
      value = value.slice(1, -1).trim();
    if (value && ["DRY_RUN", "CRON_ENABLED", "NODE_ENV"].includes(name))
      value = value.toLowerCase();
    if (value && name === "WA_API_VERSION" && /^\d+\.\d+$/.test(value))
      value = "v" + value;
    if (value) values[name] = value;
  }
  if (source.RENDER === "true") values.NODE_ENV = "production";
  const parsed = schema.safeParse(values);
  if (!parsed.success) {
    const hints: Record<string, string> = {
      DATABASE_URL: "use a PostgreSQL connection URI",
      PRICES_INR: "use a JSON object of flavor names and integer prices per kg",
      DRY_RUN: "use true or false",
      CRON_ENABLED: "use true or false",
      WA_API_VERSION: "use v27.0 or newer",
      PORT: "use an integer from 1 to 65535",
      NODE_ENV: "use production, development or test",
    };
    const issues = parsed.error.issues.map((i) => {
      const field = i.path[0];
      return field
        ? String(field) +
            " (" +
            (hints[String(field)] ?? "required, minimum 16 characters") +
            ")"
        : i.message;
    });
    throw new Error(
      "Frost Desk configuration error: " + [...new Set(issues)].join("; "),
    );
  }
  return parsed.data;
}
export const env = readConfig(process.env);
