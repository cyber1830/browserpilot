#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Command } from "commander";
import pino from "pino";
import { Agent } from "./agent.js";
import { BrowserSession } from "./browser.js";
import { ActionCache } from "./cache.js";
import { OpenAIProvider } from "./llm.js";
import { RunDatabase } from "./database.js";
import { loadScenario, summarize, type BenchmarkResult } from "./evaluator.js";
import { writeFile, mkdir } from "node:fs/promises";
import { MultiAgentCoordinator } from "./multi-agent.js";
import { writeHtmlReport } from "./html-report.js";

const logger = pino();

const program = new Command().name("browserpilot").version("0.1.0");

async function executeScenario(file: string, headed: boolean): Promise<BenchmarkResult> {
  const s = await loadScenario(file);
  const { LLM_API_KEY, LLM_MODEL, LLM_BASE_URL } = process.env;
  if (!LLM_API_KEY || !LLM_MODEL) throw new Error("Set LLM_API_KEY and LLM_MODEL");
  const vars = Object.fromEntries(Object.entries(s.vars).map(([k, env]) => {
    const v = process.env[env];
    if (v === undefined) throw new Error(`Environment variable ${env} is not set`);
    return [k, v];
  }));
  const url = /^https?:/.test(s.url) ? s.url : pathToFileURL(resolve(dirname(file), s.url)).href;
  const llm = new OpenAIProvider(LLM_MODEL, LLM_API_KEY, LLM_BASE_URL || undefined);
  const cache = await new ActionCache(".browserpilot/cache.json").load();
  const db = new RunDatabase();
  const runId = db.start(s.name || file);
  const agent = new Agent(await BrowserSession.launch(!headed), llm, cache, vars);
  const coordinator = new MultiAgentCoordinator(s.name || file, String(runId), url);
  const start = Date.now();
  let passed = true;
  let failedStep: string | undefined;
  let passedSteps = 0;
  try {
    await agent.goto(url);
    let sequence = 0;
    for (const step of s.steps) {
      sequence++;
      const stepStart = Date.now();
      const label = Object.entries(step)[0].join(": ");
      try {
        if ("act" in step) await coordinator.runBrowserStep(agent, { act: step.act });
        else if ("complete" in step) await coordinator.runBrowserGoal(agent, { maxActions: 8 });
        else if ("assert" in step) await coordinator.runBrowserStep(agent, { assert: step.assert });
        else if ("extract" in step) await coordinator.runBrowserStep(agent, { extract: step.extract });
        else await coordinator.runBrowserStep(agent, { expectText: step.expectText });
        passedSteps++;
        console.log(`[PASS] ${label}`);
        db.addStep(runId, {
          sequence, action: Object.keys(step)[0],
          input: JSON.stringify(step), output: "{}", status: "passed",
          durationMs: Date.now() - stepStart, cacheHit: false,
        });
      } catch (e) {
        passed = false;
        failedStep = label;
        console.log(`[FAIL] ${label}`);
        await mkdir(".browserpilot/reports", { recursive: true });
        await agent.browser.screenshot(`.browserpilot/reports/failure-${runId}.png`);
        db.addStep(runId, {
          sequence, action: Object.keys(step)[0],
          input: JSON.stringify(step), output: "{}", status: "failed",
          durationMs: Date.now() - stepStart, cacheHit: false,
          error: e instanceof Error ? e.message : String(e),
        });
        throw e;
      }
    }
    console.log("TEST RESULT: PASSED");
  } finally {
    const durationMs = Date.now() - start;
    const { steps, modelCalls, cacheHits } = agent.stats;
    db.finish(runId, {
      status: passed ? "passed" : "failed",
      completedAt: new Date().toISOString(),
      totalSteps: steps,
      passedSteps,
      failedSteps: passed ? 0 : 1,
      totalTokens: llm.tokens,
      modelCalls,
      durationMs,
      cacheHits,
    });
    db.close();
    console.log(`Steps: ${steps}  Model calls: ${modelCalls}  Cache hits: ${cacheHits}  ` +
      `Tokens: ${llm.tokens}  Duration: ${(durationMs / 1000).toFixed(1)}s`);
    await agent.close();
  }
  return {
    scenario: s.name || file,
    passed,
    durationMs: Date.now() - start,
    modelCalls: agent.stats.modelCalls,
    cacheHits: agent.stats.cacheHits,
    tokens: llm.tokens,
    steps: agent.stats.steps,
  };
}

program.command("run <scenario>").option("--headed").option("--repeat <count>", "repeat benchmark runs", "1")
  .action(async (file, opts) => {
    const count = Number(opts.repeat);
    if (!Number.isInteger(count) || count < 1) throw new Error("--repeat must be a positive integer");
    const results: BenchmarkResult[] = [];
    for (let i = 0; i < count; i++) {
      try { results.push(await executeScenario(file, opts.headed)); }
      catch (e) {
        process.exitCode = 1;
        const s = await loadScenario(file);
        results.push({
          scenario: s.name || file, passed: false,
          durationMs: 0, modelCalls: 0, cacheHits: 0, tokens: 0, steps: s.steps.length,
        });
      }
    }
    if (count > 1) console.log(JSON.stringify(summarize(results), null, 2));
  });

program.command("replay <scenario>").option("--headed").action(async (file, opts) => {
  await executeScenario(file, opts.headed);
});

program.command("init").option("--force").action(async (opts) => {
  await mkdir("examples", { recursive: true });
  await mkdir(".browserpilot", { recursive: true });
  const target = resolve("examples/login.json");
  await writeFile(target, JSON.stringify({
    name: "Login smoke test",
    url: "login.html",
    vars: { email: "DEMO_EMAIL", password: "DEMO_PASSWORD" },
    steps: [
      { act: "Enter {{email}} in the email field" },
      { act: "Enter {{password}} in the password field" },
      { act: "Click the login button" },
      { expectText: "Dashboard" },
    ],
  }, null, 2));
  console.log(`Initialized BrowserPilot workspace at ${resolve(".browserpilot")}`);
  console.log(`Created ${target}`);
});

program.command("report").option("--limit <count>", "number of runs", "20").action((opts) => {
  const db = new RunDatabase();
  const rows = db.list(Number(opts.limit));
  db.close();
  console.log(JSON.stringify(rows, null, 2));
});

program.command("report:html").option("--limit <count>", "number of runs", "50").action(async (opts) => {
  const db = new RunDatabase();
  const file = await writeHtmlReport(db.list(Number(opts.limit)));
  db.close();
  console.log(`HTML report written to ${file}`);
});

program.command("doctor").action(async () => {
  const checks = {
    node: process.version,
    llmApiKey: Boolean(process.env.LLM_API_KEY),
    llmModel: Boolean(process.env.LLM_MODEL),
  };
  let browserOk = false;
  try {
    const browser = await BrowserSession.launch(true);
    await browser.goto("data:text/html,<title>doctor</title>");
    browserOk = true;
    await browser.close();
  } catch (e) {
    logger.error({ err: e }, "Browser check failed");
  }
  console.log(JSON.stringify({ ...checks, browser: browserOk }, null, 2));
  if (!checks.llmApiKey || !checks.llmModel || !browserOk) process.exitCode = 1;
});

program.command("benchmark <files...>").action(async (files) => {
  const results: BenchmarkResult[] = [];
  for (const file of files) {
    try { results.push(await executeScenario(file, true)); }
    catch {
      const s = await loadScenario(file);
      results.push({ scenario: s.name || file, passed: false, durationMs: 0,
        modelCalls: 0, cacheHits: 0, tokens: 0, steps: s.steps.length });
    }
  }
  console.log(JSON.stringify(summarize(results), null, 2));
});

program.parseAsync().catch((e) => { console.error(e.message); process.exitCode = 1; });
