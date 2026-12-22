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
  if (env.DATABASE_SSL_REJECT_UNAUTHORIZED === "false") {
    return { rejectUnauthorized: false };
  }
  if (env.SUPABASE_DATABASE_URL) {
    const rootCertBase64 = env.SUPABASE_DB_SSL_ROOT_CERT_BASE64;
    if (rootCertBase64) {
      const normalized = rootCertBase64.replace(/\s/g, "");
      const certificate = Buffer.from(normalized, "base64").toString("utf8");
      if (
        !normalized ||
        Buffer.from(certificate, "utf8").toString("base64") !== normalized ||
        !certificate.includes("-----BEGIN CERTIFICATE-----")
      ) {
        throw new Error("SUPABASE_DB_SSL_ROOT_CERT_BASE64 must contain a base64-encoded PEM certificate");
      }
      return { ca: certificate, rejectUnauthorized: true };
    }

    const rootCertPath = env.SUPABASE_DB_SSL_ROOT_CERT;
    if (rootCertPath) {
      return {
        ca: readFileSync(resolve(rootCertPath), "utf8"),
        rejectUnauthorized: true,
      };
    }
    if (env.NODE_ENV === "production") {
      throw new Error(
        "Set SUPABASE_DB_SSL_ROOT_CERT or SUPABASE_DB_SSL_ROOT_CERT_BASE64 for production Supabase connections",
      );
    }
    return { rejectUnauthorized: false };
  }
  return env.NODE_ENV === "production" ? { rejectUnauthorized: true } : undefined;
}
