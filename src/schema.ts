import { readFile } from "node:fs/promises";
import { transaction } from "./db.js";
export async function migrate() {
  await transaction(async (db) => {
    await db.query("SELECT pg_advisory_xact_lock(573818, 1)");

    for (const [table, file] of [
      ["bakeries", "001_init"],
      ["webhook_inbox", "002_inbox"],
      ["identity_conflicts", "003_recovery"],
    ]) {
      const result = await db.query("SELECT to_regclass($1) AS existing", [
        table,
      ]);
      if (!result.rows[0].existing) {
        const sql = await readFile("migrations/" + file + ".sql", "utf8");
        // Use the outer transaction to hold the migration lock across all files.
        const body = /^BEGIN;([\s\S]*)COMMIT;\s*$/.exec(sql);
        if (!body) throw new Error("Unexpected migration format: " + file);
        await db.query(body[1]);
        console.info("Applied migration", file);
      }
    }
  });
}
