import { provisionDemo } from "./demo.js";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { demoSchema, transaction, type DB } from "./db.js";
import { env } from "./config/env.js";

export async function checkMode(db: DB, dryRun = env.DRY_RUN) {
  const { rows } = await db.query(
    "SELECT dry_run FROM deployment_mode WHERE singleton",
  );
  if (rows[0]?.dry_run !== dryRun)
    throw Object.assign(
      new Error("Use separate databases for testing and live orders"),
      { code: "DATABASE_MODE_MISMATCH" },
    );
}

export async function migrate() {
  await transaction(async (db) => {
    await db.query("SELECT pg_advisory_xact_lock(573818,1)");
    if (env.DEMO_MODE) {
      await db.query("CREATE SCHEMA IF NOT EXISTS " + demoSchema);
      const [schema] = (
        await db.query(
          "SELECT current_schema() AS name, pg_get_userbyid(nspowner)=current_user AS owned FROM pg_namespace WHERE nspname=$1",
          [demoSchema],
        )
      ).rows;
      if (schema?.name !== demoSchema || !schema.owned)
        throw Error("Invalid demo schema");
    } else if (
      (await db.query("SELECT current_schema() AS name")).rows[0].name ===
      "frost_demo"
    )
      throw Error("Reserved demo schema");
    await db.query(
      "CREATE TABLE IF NOT EXISTS frost_migrations(version text PRIMARY KEY, checksum text NOT NULL, installed_at timestamptz DEFAULT now())",
    );
    await db.query("ALTER TABLE frost_migrations ENABLE ROW LEVEL SECURITY");
    const files = ["001_init", "002_inbox", "003_recovery", "004_operations"];
    const legacy = ["bakeries", "webhook_inbox", "identity_conflicts"];
    for (const [i, file] of files.entries()) {
      const sql = (await readFile("migrations/" + file + ".sql", "utf8"))
        .split("\r\n")
        .join("\n");
      const checksum = createHash("sha256").update(sql).digest("hex");
      const existing = (
        await db.query(
          "SELECT checksum FROM frost_migrations WHERE version=$1",
          [file],
        )
      ).rows[0];
      if (existing) {
        if (existing.checksum !== checksum)
          throw new Error("Migration checksum mismatch: " + file);
        continue;
      }
      const adopted =
        legacy[i] &&
        (await db.query("SELECT to_regclass($1) AS tbl", [legacy[i]])).rows[0]
          .tbl;
      if (!adopted) {
        const body = /^BEGIN;([\s\S]*)COMMIT;\s*$/.exec(sql);
        if (!body) throw new Error("Unexpected migration format: " + file);
        await db.query(body[1]);
        console.info("Applied migration", file);
      }
      await db.query(
        "INSERT INTO frost_migrations(version,checksum) VALUES($1,$2)",
        [file, checksum],
      );
    }
    // Refuse to promote a database containing simulated traffic.
    if (
      (
        await db.query(
          "SELECT 1 FROM outbound_messages WHERE dry_run<>$1 UNION ALL SELECT 1 FROM webhook_inbox WHERE dry_run<>$1 LIMIT 1",
          [env.DRY_RUN],
        )
      ).rowCount
    )
      throw Object.assign(new Error("Mixed delivery modes"), {
        code: "DATABASE_MODE_MISMATCH",
      });
    await db.query(
      "INSERT INTO deployment_mode(dry_run) VALUES($1) ON CONFLICT DO NOTHING",
      [env.DRY_RUN],
    );
    await checkMode(db);
    if (env.DEMO_MODE) await provisionDemo(db);
  });
}
