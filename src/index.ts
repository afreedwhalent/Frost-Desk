import { migrate } from "./schema.js";
import express from "express";
import { z } from "zod";
import { env } from "./config/env.js";
import { pool } from "./db.js";
import { register } from "./jobs/reviewAndCelebration.js";
import { admin, jobs } from "./routes/admin.js";
import { webhook, dispatch } from "./routes/webhook.js";

export const app = express();
app.disable("x-powered-by");
app.use("/webhook", webhook);
app.use(express.json({ limit: "2mb" }));
app.use("/admin", admin);
app.use("/cron", jobs);
app.get("/health", async (_req, res) => {
  await pool.query("SELECT 1 FROM bakeries LIMIT 1");
  res.json({ service: "Frost Desk", ok: true });
});
const errors: express.ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof z.ZodError || err.status === 400)
    return void res.sendStatus(400);
  if (err.status === 413 || err.status === 415)
    return void res.sendStatus(err.status);
  console.error("Request failed", err.code ?? "internal");
  res.sendStatus(500);
};
app.use(errors);
if (env.NODE_ENV !== "test") {
  try {
    if (process.env.RENDER === "true") await migrate();
    await pool.query(
      "SELECT lease,available_at FROM outbound_messages LIMIT 0",
    );
  } catch (error) {
    const code =
      error instanceof Error && "code" in error
        ? String(error.code)
        : "unknown";
    console.error(
      "Database startup failed",
      code,
      "Check DATABASE_URL, TLS, network access and migration permissions.",
    );
    await pool.end();
    process.exit(1);
  }
  const server = app.listen(env.PORT, () =>
    console.info("Frost Desk", env.PORT, { dryRun: env.DRY_RUN }),
  );
  const tasks = env.CRON_ENABLED ? register() : [];
  const poll = setInterval(
    () => void dispatch().catch(() => console.error("Dispatch failed")),
    1500,
  );
  const close = () => {
    clearInterval(poll);
    for (const task of tasks) void task.stop();
    server.close(() => {
      void dispatch().finally(() => pool.end());
    });
  };
  process.once("SIGTERM", close);
  process.once("SIGINT", close);
}
