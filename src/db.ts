import { Pool, type PoolClient } from "pg";
import { env } from "./config/env.js";
export const demoSchema =
  env.NODE_ENV === "test"
    ? "demo_test_" + crypto.randomUUID().replaceAll("-", "")
    : "frost_demo";
const uri = new URL(env.DATABASE_URL);
if (env.DEMO_MODE)
  uri.searchParams.set("options", "-c search_path=" + demoSchema);
export const pool = new Pool({
  connectionString: env.DEMO_MODE ? uri.href : env.DATABASE_URL,
  connectionTimeoutMillis: 4000,
  statement_timeout: 10000,
});
pool.on("error", () => console.error("Database connection error"));
export type DB = PoolClient;
export async function transaction<T>(run: (db: DB) => Promise<T>) {
  const db = await pool.connect();
  const onError = () => console.error("Database transaction connection lost");
  db.on("error", onError);
  try {
    await db.query("BEGIN");
    const result = await run(db);
    await db.query("COMMIT");
    return result;
  } catch (e) {
    await db.query("ROLLBACK");
    throw e;
  } finally {
    db.off("error", onError);
    db.release();
  }
}
