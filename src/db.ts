import { Pool, type PoolClient } from "pg";
import { env } from "./config/env.js";
export const pool = new Pool({
  connectionString: env.DATABASE_URL,
  connectionTimeoutMillis: 4000,
  statement_timeout: 10000,
});
pool.on("error", () => console.error("Database connection error"));
export type DB = PoolClient;
export async function transaction<T>(run: (db: DB) => Promise<T>) {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const result = await run(db);
    await db.query("COMMIT");
    return result;
  } catch (e) {
    await db.query("ROLLBACK");
    throw e;
  } finally {
    db.release();
  }
}
