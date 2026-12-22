import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ConnectionOptions } from "node:tls";

export function databaseConnectionString(env = process.env): string {
  const connectionString = env.SUPABASE_DATABASE_URL || env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("Set SUPABASE_DATABASE_URL or DATABASE_URL to connect to PostgreSQL");
  }
  return connectionString;
}

export function databaseSsl(env = process.env): ConnectionOptions | undefined {
  if (env.SUPABASE_DATABASE_URL) {
    const rootCertPath = env.SUPABASE_DB_SSL_ROOT_CERT;
    if (rootCertPath) {
      return {
        ca: readFileSync(resolve(rootCertPath), "utf8"),
        rejectUnauthorized: true,
      };
    }
    if (env.NODE_ENV === "production") {
      throw new Error("SUPABASE_DB_SSL_ROOT_CERT is required for production Supabase connections");
    }
    return { rejectUnauthorized: false };
  }
  return env.NODE_ENV === "production" ? { rejectUnauthorized: true } : undefined;
}
