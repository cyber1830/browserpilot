import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { decryptSecret, encryptSecret } from "../src/secret-store.js";
import { assertPublicHttpUrl } from "../src/public-url.js";
import { getProviderConfig, ProviderSchema } from "../src/providers.js";
import { databaseConnectionString, databaseSsl } from "../src/database-config.js";

const originalKey = process.env.APP_ENCRYPTION_KEY;

afterEach(() => {
  if (originalKey === undefined) delete process.env.APP_ENCRYPTION_KEY;
  else process.env.APP_ENCRYPTION_KEY = originalKey;
});

describe("SaaS security primitives", () => {
  it("uses the Supabase URL, secures TLS, and enforces certificate verification in production", () => {
    expect(databaseConnectionString({
      SUPABASE_DATABASE_URL: "postgresql://supabase",
      DATABASE_URL: "postgresql://local",
    })).toBe("postgresql://supabase");
    expect(databaseSsl({ SUPABASE_DATABASE_URL: "postgresql://supabase" }))
      .toEqual({ rejectUnauthorized: false });
    expect(() => databaseSsl({
      SUPABASE_DATABASE_URL: "postgresql://supabase",
      NODE_ENV: "production",
    })).toThrow(/SUPABASE_DB_SSL_ROOT_CERT/);
    const certificate = "-----BEGIN CERTIFICATE-----\nZHVtbXk=\n-----END CERTIFICATE-----\n";
    expect(databaseSsl({
      SUPABASE_DATABASE_URL: "postgresql://supabase",
      NODE_ENV: "production",
      SUPABASE_DB_SSL_ROOT_CERT_BASE64: Buffer.from(certificate).toString("base64"),
    })).toEqual({ ca: certificate, rejectUnauthorized: true });
    expect(databaseConnectionString({ DATABASE_URL: "postgresql://local" }))
      .toBe("postgresql://local");
    expect(databaseSsl({ DATABASE_URL: "postgresql://local" })).toBeUndefined();
  });

  it("encrypts provider credentials and rejects tampering", () => {
    process.env.APP_ENCRYPTION_KEY = randomBytes(32).toString("base64");
    const secret = "gsk-test-provider-key";
    const encrypted = encryptSecret(secret);
    expect(encrypted.ciphertext).not.toContain(secret);
    expect(decryptSecret(encrypted)).toBe(secret);
    expect(() => decryptSecret({ ...encrypted, authTag: Buffer.alloc(16).toString("base64") }))
      .toThrow();
  });

  it("rejects local and non-HTTP browser targets", async () => {
    await expect(assertPublicHttpUrl("http://127.0.0.1:8080")).rejects.toThrow(/private/i);
    await expect(assertPublicHttpUrl("http://[::1]:8080")).rejects.toThrow(/private/i);
    await expect(assertPublicHttpUrl("http://[::ffff:7f00:1]")).rejects.toThrow(/private/i);
    await expect(assertPublicHttpUrl("http://localhost")).rejects.toThrow(/private/i);
    await expect(assertPublicHttpUrl("file:///C:/Windows/win.ini")).rejects.toThrow(/HTTP/i);
  });

  it("supports the configured model providers through their compatible API endpoints", () => {
    expect(ProviderSchema.options).toEqual(["groq", "openai", "openrouter"]);
    expect(getProviderConfig("groq").baseUrl).toBe("https://api.groq.com/openai/v1");
    expect(getProviderConfig("openai").modelsUrl).toBe("https://api.openai.com/v1/models");
    expect(getProviderConfig("openrouter").modelsUrl).toBe("https://openrouter.ai/api/v1/models");
  });
});
