import { queueDemoCheck } from "./demoCheck.js";
import { checkDemoSender } from "./demo.js";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import { shop } from "./operations.js";
import { track, settle } from "./background.js";
import { transaction } from "./db.js";
import { checkMode, migrate } from "./schema.js";
import express from "express";
import { z } from "zod";
import { env } from "./config/env.js";
import { pool } from "./db.js";
import { register } from "./jobs/reviewAndCelebration.js";
import { admin, jobs } from "./routes/admin.js";
import { webhook, dispatch } from "./routes/webhook.js";

export const app = express();
app.disable("x-powered-by");
if (process.env.RENDER === "true") app.set("trust proxy", 1);
app.use(
  helmet({
    strictTransportSecurity:
      env.NODE_ENV === "production" ? { maxAge: 31536000 } : false,
    contentSecurityPolicy: {
      directives: {
        "upgrade-insecure-requests": env.NODE_ENV === "production" ? [] : null,
        "form-action": ["'none'"],
        "frame-ancestors": ["'none'"],
      },
    },
  }),
);
app.use((_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});
const limit = (max: number) =>
  rateLimit({
    windowMs: 60000,
    limit: max,
    standardHeaders: "draft-7",
    legacyHeaders: false,
  });
app.use(["/admin", "/shop", "/cron"], limit(180));
app.use("/webhook", limit(1200), webhook);
app.use(express.static("public", { dotfiles: "deny", extensions: ["html"] }));
app.use(express.json({ limit: "2mb" }));
app.use("/shop", shop);
app.use("/admin", admin);
app.use("/cron", jobs);
app.get("/health", async (_req, res) => {
  await pool.query("SELECT 1 FROM bakeries LIMIT 1");
  res.json({
    service: "Frost Desk",
    ok: true,
    ...(env.DEMO_MODE
      ? { demo: env.DEMO_PHONE ? "configured" : "locked" }
      : {}),
  });
});
const errors: express.ErrorRequestHandler = (err, _req, res, _next) => {
  if (err.code === "23505") return void res.sendStatus(409);
  if (err.code === "23503") return void res.sendStatus(400);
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
    if (process.env.RENDER === "true" || env.DEMO_MODE) await migrate();
    await transaction(checkMode);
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
    console.info("Frost Desk", env.PORT, {
      dryRun: env.DRY_RUN,
      demo: env.DEMO_MODE,
      paired: Boolean(env.DEMO_PHONE),
    }),
  );
  if (env.DEMO_MODE && env.DEMO_PHONE) {
    void checkDemoSender();
    if (env.DEMO_CHECK_UNTIL && Date.parse(env.DEMO_CHECK_UNTIL) > Date.now()) {
      void track(queueDemoCheck(undefined, true))
        .then((queued) => console.info("Demo diagnostic queued", queued))
        .catch(() => console.warn("Demo diagnostic unavailable"));
    }
    void pool
      .query(
        `SELECT (SELECT count(*) FROM webhook_events WHERE event_type='message') AS inbound,
     count(*) AS replies, count(*) FILTER(WHERE status='FAILED' OR delivery_status='failed') AS failures FROM outbound_messages`,
      )
      .then(({ rows }) =>
        console.info(
          "Demo totals",
          rows[0].inbound,
          rows[0].replies,
          rows[0].failures,
        ),
      )
      .catch(() => console.warn("Demo totals unavailable"));
  }
  const tasks = env.CRON_ENABLED ? register() : [];
  let running = false,
    closing = false;
  const poll = setInterval(() => {
    if (running || closing) return;
    running = true;
    void track(dispatch())
      .catch(() => console.error("Dispatch failed"))
      .finally(() => {
        running = false;
      });
  }, 1500);
  async function close() {
    if (closing) return;
    closing = true;
    clearInterval(poll);
    const watchdog = setTimeout(() => process.exit(1), 25000);
    watchdog.unref();
    const closed = new Promise<void>((resolve) =>
      server.close(() => resolve()),
    );
    await Promise.allSettled(tasks.map((t) => t.stop()));
    await closed;
    await settle();
    await pool.end();
    clearTimeout(watchdog);
  }
  process.once("SIGTERM", close);
  process.once("SIGINT", close);
}
