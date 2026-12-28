import { readFile } from "node:fs/promises";
import { pool } from "./db.js";
try {
  for (const [table, file] of [
    ["bakeries", "001_init"],
    ["webhook_inbox", "002_inbox"],
    ["identity_conflicts", "003_recovery"],
  ]) {
    const result = await pool.query("SELECT to_regclass($1) AS existing", [
      table,
    ]);
    if (!result.rows[0].existing)
      await pool.query(await readFile("migrations/" + file + ".sql", "utf8"));
  }
} finally {
  await pool.end();
}
