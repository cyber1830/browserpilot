import { randomBytes, randomUUID, scrypt, timingSafeEqual, createHash } from "node:crypto";
import { promisify } from "node:util";
import { resolve } from "node:path";
import express, { type Request, type Response } from "express";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import pino from "pino";
import { Pool } from "pg";
import { z } from "zod";
import { Agent } from "./agent.js";
import { BrowserSession } from "./browser.js";
import { OpenAIProvider } from "./llm.js";
import { assertPublicHttpUrl } from "./public-url.js";
import { decryptSecret, encryptSecret, validateEncryptionKey } from "./secret-store.js";
import { getProviderConfig, ProviderSchema, type ProviderId } from "./providers.js";
import { runMigrations } from "./migrations.js";
import { databaseConnectionString, databaseSsl } from "./database-config.js";
import { MultiAgentCoordinator } from "./multi-agent.js";

const logger = pino();
const connectionString = databaseConnectionString();
validateEncryptionKey();

const isProduction = process.env.NODE_ENV === "production";
const pool = new Pool({
  connectionString,
  max: Number(process.env.DB_POOL_SIZE || 10),
  ssl: databaseSsl(),
});
const app = express();

app.disable("x-powered-by");
// Render/Cloudflare sit behind a trusted reverse proxy. This lets
// express-rate-limit derive the real client IP from X-Forwarded-For.
app.set("trust proxy", 1);
app.use(helmet({
  contentSecurityPolicy: isProduction ? undefined : false,
  crossOriginEmbedderPolicy: false,
}));
app.use(express.json({ limit: "32kb" }));

app.use("/api", (req, res, next) => {
  const requestOrigin = req.get("origin");
  if (requestOrigin && configuredOrigins.has(requestOrigin)) {
    res.setHeader("Access-Control-Allow-Origin", requestOrigin);
    res.setHeader("Access-Control-Allow-Credentials", "true");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
    if (req.method === "OPTIONS") { res.sendStatus(204); return; }
  }
  if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) {
    const origin = req.get("origin");
    if (origin) {
      try {
        const originUrl = new URL(origin);
        const isLocalDevelopmentOrigin = !isProduction && developmentOrigins.has(originUrl.origin);
        if (originUrl.host !== req.get("host") && !isLocalDevelopmentOrigin && !configuredOrigins.has(originUrl.origin)) {
          res.status(403).json({ error: "Cross-origin request rejected" });
          return;
        }
        if (configuredOrigins.has(originUrl.origin)) {
          res.setHeader("Access-Control-Allow-Origin", originUrl.origin);
          res.setHeader("Access-Control-Allow-Credentials", "true");
        }
      } catch {
        res.status(403).json({ error: "Invalid request origin" });
        return;
      }
    }
  }
  next();
});

const authRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: "draft-7",
  legacyHeaders: false,
});
const providerRateLimit = rateLimit({
  windowMs: 60 * 1000,
  limit: 10,
  standardHeaders: "draft-7",
  legacyHeaders: false,
});
const developmentOrigins = new Set([
  "http://localhost:5173",
  "http://127.0.0.1:5173",
]);
const configuredOrigins = new Set((process.env.FRONTEND_ORIGIN || "").split(",").map((v) => v.trim()).filter(Boolean));
const runRateLimit = rateLimit({
  windowMs: 60 * 1000,
  limit: 10,
  standardHeaders: "draft-7",
  legacyHeaders: false,
});

const previewFrames = new Map<string, Buffer>();
const runStreams = new Map<string, Set<Response>>();
function publishRunEvent(runId: string, event: unknown): void {
  const clients = runStreams.get(runId);
  if (!clients) return;
  for (const client of clients) client.write(`data: ${JSON.stringify(event)}\n\n`);
}
const activeRunIds = new Set<string>();
const SESSION_DAYS = 7;
const PASSWORD_MIN_LENGTH = 12;

const RegisterBody = z.object({
  email: z.string().email().max(254),
  password: z.string().min(PASSWORD_MIN_LENGTH).max(128),
});
const LoginBody = z.object({
  email: z.string().email().max(254),
  password: z.string().min(1).max(128),
});
const ProviderKeyBody = z.object({
  provider: ProviderSchema,
  apiKey: z.string().trim().min(20).max(512),
});
const RunBody = z.object({
  url: z.string().url().max(2048),
  instruction: z.string().trim().min(3).max(2000),
  expectedText: z.string().trim().max(500).optional(),
  completeGoal: z.boolean().default(false),
  provider: ProviderSchema,
  model: z.string().trim().min(1).max(160),
});

const scryptAsync = promisify(scrypt);

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const derived = await scryptAsync(password, salt, 64) as Buffer;
  return `${salt.toString("hex")}:${derived.toString("hex")}`;
}

async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [saltHex, hashHex] = stored.split(":");
  if (!saltHex || !hashHex || !/^[a-f0-9]{32}$/.test(saltHex) ||
      !/^[a-f0-9]{128}$/.test(hashHex)) return false;
  const expected = Buffer.from(hashHex, "hex");
  const actual = await scryptAsync(password, Buffer.from(saltHex, "hex"), expected.length) as Buffer;
  return timingSafeEqual(actual, expected);
}

function cookieToken(req: Request): string | undefined {
  const cookie = req.get("cookie");
  if (!cookie) return undefined;
  for (const part of cookie.split(";")) {
    const [name, ...value] = part.trim().split("=");
    if (name === "mini_e2e_session") return value.join("=");
  }
  return undefined;
}

function setSessionCookie(res: Response, token: string): void {
  const secure = isProduction ? "; Secure" : "";
  const sameSite = isProduction ? "None" : "Strict";
  res.setHeader(
    "Set-Cookie",
    `mini_e2e_session=${encodeURIComponent(token)}; HttpOnly; SameSite=${sameSite}; Path=/; Max-Age=${SESSION_DAYS * 86400}${secure}`,
  );
}

function clearSessionCookie(res: Response): void {
  const secure = isProduction ? "; Secure" : "";
  const sameSite = isProduction ? "None" : "Strict";
  res.setHeader(
    "Set-Cookie",
    `mini_e2e_session=; HttpOnly; SameSite=${sameSite}; Path=/; Max-Age=0${secure}`,
  );
}

async function authenticatedUser(req: Request, res: Response): Promise<string | undefined> {
  const token = cookieToken(req);
  if (!token) {
    res.status(401).json({ error: "Sign in to continue" });
    return undefined;
  }
  const result = await pool.query<{ user_id: string }>(
    "SELECT user_id FROM app_sessions WHERE token_hash = $1 AND expires_at > NOW()",
    [hashToken(token)],
  );
  if (!result.rowCount) {
    clearSessionCookie(res);
    res.status(401).json({ error: "Session expired; sign in again" });
    return undefined;
  }
  return result.rows[0].user_id;
}

async function createSession(userId: string, res: Response): Promise<void> {
  const token = randomBytes(32).toString("base64url");
  await pool.query(
    "INSERT INTO app_sessions (token_hash,user_id,expires_at) VALUES ($1,$2,NOW() + INTERVAL '7 days')",
    [hashToken(token), userId],
  );
  setSessionCookie(res, token);
}

async function storedProviderKey(userId: string, provider: ProviderId): Promise<string | undefined> {
  const result = await pool.query<{ ciphertext: string; nonce: string; auth_tag: string }>(
    "SELECT ciphertext,nonce,auth_tag FROM provider_credentials WHERE user_id = $1 AND provider = $2",
    [userId, provider],
  );
  const encrypted = result.rows[0];
  if (!encrypted) return undefined;
  return decryptSecret({
    ciphertext: encrypted.ciphertext,
    nonce: encrypted.nonce,
    authTag: encrypted.auth_tag,
  });
}

app.post("/api/auth/register", authRateLimit, async (req, res) => {
  const parsed = RegisterBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Use a valid email and a password of at least 12 characters" });
    return;
  }
  const email = parsed.data.email.toLowerCase();
  const userId = randomUUID();
  try {
    await pool.query(
      "INSERT INTO app_users (id,email,password_hash) VALUES ($1,$2,$3)",
      [userId, email, await hashPassword(parsed.data.password)],
    );
    await createSession(userId, res);
    res.status(201).json({ user: { id: userId, email } });
  } catch (error) {
    if ((error as { code?: string }).code === "23505") {
      res.status(409).json({ error: "An account with this email already exists" });
      return;
    }
    throw error;
  }
});

app.post("/api/auth/login", authRateLimit, async (req, res) => {
  const parsed = LoginBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Enter a valid email and password" });
    return;
  }
  const result = await pool.query<{ id: string; email: string; password_hash: string }>(
    "SELECT id,email,password_hash FROM app_users WHERE email = $1",
    [parsed.data.email.toLowerCase()],
  );
  const user = result.rows[0];
  if (!user || !(await verifyPassword(parsed.data.password, user.password_hash))) {
    res.status(401).json({ error: "Email or password is incorrect" });
    return;
  }
  await createSession(user.id, res);
  res.json({ user: { id: user.id, email: user.email } });
});

app.post("/api/auth/logout", async (req, res) => {
  const token = cookieToken(req);
  if (token) await pool.query("DELETE FROM app_sessions WHERE token_hash = $1", [hashToken(token)]);
  clearSessionCookie(res);
  res.status(204).end();
});

app.get("/api/auth/me", async (req, res) => {
  const userId = await authenticatedUser(req, res);
  if (!userId) return;
  const result = await pool.query<{ email: string }>("SELECT email FROM app_users WHERE id = $1", [userId]);
  const configured = await pool.query(
    "SELECT provider FROM provider_credentials WHERE user_id = $1 ORDER BY provider",
    [userId],
  );
  res.json({
    user: { id: userId, email: result.rows[0].email },
    configuredProviders: configured.rows.map((row) => row.provider),
  });
});

app.put("/api/settings/provider-key", providerRateLimit, async (req, res) => {
  const userId = await authenticatedUser(req, res);
  if (!userId) return;
  const parsed = ProviderKeyBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Choose a provider and enter a valid API key" });
    return;
  }
  const encrypted = encryptSecret(parsed.data.apiKey);
  await pool.query(`
    INSERT INTO provider_credentials (user_id,provider,ciphertext,nonce,auth_tag)
    VALUES ($1,$2,$3,$4,$5)
    ON CONFLICT (user_id,provider) DO UPDATE SET
      ciphertext = EXCLUDED.ciphertext,
      nonce = EXCLUDED.nonce,
      auth_tag = EXCLUDED.auth_tag,
      updated_at = NOW()
  `, [userId, parsed.data.provider, encrypted.ciphertext, encrypted.nonce, encrypted.authTag]);
  res.json({ configured: true });
});

app.delete("/api/settings/provider-key", providerRateLimit, async (req, res) => {
  const userId = await authenticatedUser(req, res);
  if (!userId) return;
  const parsed = ProviderSchema.safeParse(req.query.provider);
  if (!parsed.success) {
    res.status(400).json({ error: "Choose a supported provider" });
    return;
  }
  await pool.query(
    "DELETE FROM provider_credentials WHERE user_id = $1 AND provider = $2",
    [userId, parsed.data],
  );
  res.status(204).end();
});

app.get("/api/models", providerRateLimit, async (req, res) => {
  const userId = await authenticatedUser(req, res);
  if (!userId) return;
  const parsedProvider = ProviderSchema.safeParse(req.query.provider);
  if (!parsedProvider.success) {
    res.status(400).json({ error: "Choose a supported provider" });
    return;
  }
  const provider = parsedProvider.data;
  const apiKey = await storedProviderKey(userId, provider);
  if (!apiKey) {
    res.status(409).json({ error: `Add your ${provider} API key before loading models` });
    return;
  }
  const { modelsUrl } = getProviderConfig(provider);
  const response = await fetch(modelsUrl, {
    headers: { Authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    res.status(502).json({ error: `${provider} could not load models; check the saved API key` });
    return;
  }
  const body: unknown = await response.json();
  const models = z.object({ data: z.array(z.object({ id: z.string() }).passthrough()) })
    .parse(body).data.map(({ id }) => id).sort();
  res.json({ models });
});

async function saveFrame(runId: string, agent: Agent): Promise<void> {
  if (!previewFrames.has(runId) && previewFrames.size >= 100) {
    const oldest = previewFrames.keys().next().value;
    if (oldest) previewFrames.delete(oldest);
  }
  previewFrames.set(runId, await agent.browser.page.screenshot({ type: "jpeg", quality: 65 }));
}

async function executeBrowserRun(input: {
  id: string;
  url: string;
  instruction: string;
  expectedText?: string;
  completeGoal: boolean;
  provider: ProviderId;
  model: string;
  apiKey: string;
}): Promise<void> {
  if (activeRunIds.has(input.id)) return;
  activeRunIds.add(input.id);
  let agent: Agent | undefined;
  try {
    await pool.query("UPDATE browser_runs SET status = 'running' WHERE id = $1", [input.id]);
    const browser = await BrowserSession.launch(true, true);
    agent = new Agent(
      browser,
      new OpenAIProvider(input.model, input.apiKey, getProviderConfig(input.provider).baseUrl),
    );
    await agent.goto(input.url);
    await saveFrame(input.id, agent);
    if (input.completeGoal) {
      const currentAgent = agent;
      const coordinator = new MultiAgentCoordinator(input.instruction, input.id, input.url);
      coordinator.on("event", (event) => { publishRunEvent(input.id, event); void saveFrame(input.id, currentAgent); });
      await coordinator.runBrowserGoal(currentAgent, { maxActions: 8, expectedText: input.expectedText });
    } else {
      const coordinator = new MultiAgentCoordinator(input.instruction, input.id, input.url);
      coordinator.on("event", (event) => { publishRunEvent(input.id, event); void saveFrame(input.id, agent!); });
      await coordinator.runBrowserStep(agent, { act: input.instruction });
      await saveFrame(input.id, agent);
      if (input.expectedText) {
        await coordinator.runBrowserStep(agent, { expectText: input.expectedText });
        await saveFrame(input.id, agent);
      }
    }
    await pool.query(
      "UPDATE browser_runs SET status = 'passed', result = $2, completed_at = NOW() WHERE id = $1",
      [input.id, "Run completed successfully"],
    );
  } catch (error) {
    const result = error instanceof Error ? error.message : "The browser run failed";
    if (agent) {
      try {
        await saveFrame(input.id, agent);
      } catch (frameError) {
        logger.warn({ runId: input.id, err: frameError }, "Could not capture failure preview");
      }
    }
    await pool.query(
      "UPDATE browser_runs SET status = 'failed', result = $2, completed_at = NOW() WHERE id = $1",
      [input.id, result.slice(0, 1000)],
    );
    logger.error({ runId: input.id, error: result }, "Browser run failed");
  } finally {
    if (agent) await agent.close();
    activeRunIds.delete(input.id);
  }
}

app.post("/api/runs", runRateLimit, async (req, res) => {
  const userId = await authenticatedUser(req, res);
  if (!userId) return;
  const parsed = RunBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Provide a website URL, instruction, and model" });
    return;
  }
  let target: URL;
  try {
    target = await assertPublicHttpUrl(parsed.data.url);
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : "Invalid target URL" });
    return;
  }
  const apiKey = await storedProviderKey(userId, parsed.data.provider);
  if (!apiKey) {
    res.status(409).json({ error: `Add your ${parsed.data.provider} API key before starting a run` });
    return;
  }
  const running = await pool.query<{ count: string }>(
    "SELECT COUNT(*)::text AS count FROM browser_runs WHERE user_id = $1 AND status IN ('queued','running')",
    [userId],
  );
  if (Number(running.rows[0].count) >= 2) {
    res.status(429).json({ error: "You already have two browser runs in progress" });
    return;
  }
  const id = randomUUID();
  await pool.query(`
    INSERT INTO browser_runs (id,user_id,target_url,instruction,model,status,provider)
    VALUES ($1,$2,$3,$4,$5,'queued',$6)
  `, [id, userId, target.toString(), parsed.data.instruction, parsed.data.model, parsed.data.provider]);
  res.status(202).json({ id, status: "queued" });
  void executeBrowserRun({
    id,
    url: target.toString(),
    instruction: parsed.data.instruction,
    expectedText: parsed.data.expectedText,
    completeGoal: parsed.data.completeGoal,
    provider: parsed.data.provider,
    model: parsed.data.model,
    apiKey,
  }).catch(async (error) => {
    logger.error({ runId: id, err: error }, "Browser worker crashed");
    try {
      await pool.query(
        "UPDATE browser_runs SET status = 'failed', result = 'Browser worker stopped unexpectedly', completed_at = NOW() WHERE id = $1",
        [id],
      );
    } catch (databaseError) {
      logger.fatal({ runId: id, err: databaseError }, "Could not persist browser worker failure");
    }
  });
});

app.get("/api/health", async (_req, res) => {
  await pool.query("SELECT 1");
  res.json({ status: "ok" });
});

app.get("/api/runs", async (req, res) => {
  const userId = await authenticatedUser(req, res);
  if (!userId) return;
  const result = await pool.query(`
    SELECT id,target_url AS "targetUrl",instruction,model,provider,status,result,
           created_at AS "createdAt",completed_at AS "completedAt"
    FROM browser_runs WHERE user_id = $1 ORDER BY created_at DESC LIMIT 25
  `, [userId]);
  res.json({ runs: result.rows });
});

app.get("/api/reports/html", async (req, res) => {
  const userId = await authenticatedUser(req, res);
  if (!userId) return;
  const result = await pool.query(`
    SELECT instruction AS goal,status,model_calls AS "modelCalls",cache_hits AS "cacheHits",
           total_tokens AS "totalTokens",duration_ms AS "durationMs",completed_at AS "completedAt"
    FROM browser_runs WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50
  `, [userId]);
  const esc = (value: unknown) => String(value ?? "").replace(/[&<>\"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
  const rows = result.rows.map((run) => `<tr><td>${esc(run.goal)}</td><td class="${esc(run.status)}">${esc(run.status)}</td><td>${run.modelCalls}</td><td>${run.cacheHits}</td><td>${run.totalTokens}</td><td>${run.durationMs} ms</td><td>${esc(run.completedAt)}</td></tr>`).join("");
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.send(`<!doctype html><meta charset="utf-8"><title>BrowserPilot Report</title><style>body{font:14px system-ui;margin:32px;background:#0b1020;color:#e5e7eb}h1{color:#a78bfa}table{border-collapse:collapse;width:100%;background:#111827}th,td{padding:12px;border-bottom:1px solid #293244;text-align:left}th{color:#93c5fd}.passed{color:#34d399}.failed{color:#fb7185}</style><h1>BrowserPilot Test Report</h1><p>${result.rows.length} recent runs</p><table><thead><tr><th>Goal</th><th>Status</th><th>Model calls</th><th>Cache hits</th><th>Tokens</th><th>Duration</th><th>Completed</th></tr></thead><tbody>${rows}</tbody></table>`);
});

app.get("/api/runs/:id", async (req, res) => {
  const userId = await authenticatedUser(req, res);
  if (!userId) return;
  const result = await pool.query(`
    SELECT id,target_url AS "targetUrl",instruction,model,provider,status,result,
           created_at AS "createdAt",completed_at AS "completedAt"
    FROM browser_runs WHERE id = $1 AND user_id = $2
  `, [req.params.id, userId]);
  if (!result.rowCount) {
    res.status(404).json({ error: "Run not found" });
    return;
  }
  res.json({ run: result.rows[0] });
});

app.get("/api/runs/:id/preview", async (req, res) => {
  const userId = await authenticatedUser(req, res);
  if (!userId) return;
  const owned = await pool.query(
    "SELECT 1 FROM browser_runs WHERE id = $1 AND user_id = $2",
    [req.params.id, userId],
  );
  if (!owned.rowCount) {
    res.status(404).end();
    return;
  }
  const frame = previewFrames.get(req.params.id);
  if (!frame) {
    res.status(204).end();
    return;
  }
  res.setHeader("Content-Type", "image/jpeg");
  res.setHeader("Cache-Control", "no-store");
  res.send(frame);
});

app.get("/api/runs/:id/events", async (req, res) => {
  const userId = await authenticatedUser(req, res);
  if (!userId) return;
  const owned = await pool.query("SELECT 1 FROM browser_runs WHERE id = $1 AND user_id = $2", [req.params.id, userId]);
  if (!owned.rowCount) { res.status(404).end(); return; }
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.write(`event: ready\ndata: ${JSON.stringify({ runId: req.params.id })}\n\n`);
  const clients = runStreams.get(req.params.id) ?? new Set<Response>();
  clients.add(res); runStreams.set(req.params.id, clients);
  const cleanup = () => { clients.delete(res); if (!clients.size) runStreams.delete(req.params.id); };
  req.on("close", cleanup);
});

if (isProduction) {
  const webPath = resolve("apps/web/dist");
  app.use(express.static(webPath, { index: false, maxAge: "1h" }));
  app.get("/{*path}", (_req, res) => res.sendFile(resolve(webPath, "index.html")));
}

app.use((error: unknown, _req: Request, res: Response, _next: express.NextFunction) => {
  logger.error({ err: error }, "Request failed");
  if (!res.headersSent) res.status(500).json({ error: "Internal server error" });
});

let httpServer: ReturnType<typeof app.listen> | undefined;

async function start(): Promise<void> {
  await runMigrations(pool);
  const port = Number(process.env.PORT || 3001);
  httpServer = app.listen(port, () => logger.info({ port }, "BrowserPilot SaaS server listening"));
}

void start().catch((error) => {
  logger.fatal({ err: error }, "Could not start SaaS server");
  process.exitCode = 1;
});

process.on("SIGTERM", async () => {
  httpServer?.close();
  await pool.end();
});
