import { pool } from "./db.js";
import { migrate } from "./schema.js";
try {
  await migrate();
} finally {
  await pool.end();
}
