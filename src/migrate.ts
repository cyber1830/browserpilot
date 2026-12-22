import { Pool } from "pg";
import { runMigrations } from "./migrations.js";
import { databaseConnectionString, databaseSsl } from "./database-config.js";

const pool = new Pool({
  connectionString: databaseConnectionString(),
  ssl: databaseSsl(),
});
try {
  await runMigrations(pool);
  console.log("Database schema is up to date.");
} finally {
  await pool.end();
}
