import "dotenv/config";
import { z } from "zod";
const key = z.string().trim().min(16);
const flag = z.enum(["true", "false"]).transform((v) => v === "true");
const prices = z
  .record(
    z.string().regex(/^[A-Za-z][A-Za-z -]{0,18}$/),
    z.int().min(100).max(100000),
  )
  .refine((v) => Object.keys(v).length >= 1 && Object.keys(v).length <= 10);
export const env = z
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
    "Use independent credentials",
  )
  .parse(process.env);
