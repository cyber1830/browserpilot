import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { Agent } from "../src/agent.js";
import { BrowserSession, type Target } from "../src/browser.js";
import { ActionCache } from "../src/cache.js";
import type { LLMProvider } from "../src/llm.js";

/** Scripted stand-in for the model, so tests are deterministic. */
const fake: LLMProvider = {
  tokens: 0,
  async planAction(instruction: string, els: Target[]) {
    const want = instruction.includes("email") ? "Email" : instruction.includes("password") ? "Password" : "Log in";
    const value = instruction.match(/\{\{\w+\}\}/)?.[0];
    return { kind: value ? "fill" : "click", index: els.findIndex((e) => e.name === want), value };
  },
  async judge() { return { passed: true, reason: "ok" }; },
  async extract(_instruction: string, pageText: string) {
    return { value: pageText.includes("Dashboard") ? "Dashboard" : "" };
  },
};
const goalFake: LLMProvider = {
  tokens: 0,
  async planAction(_instruction: string, elements: Target[], history = []) {
    const targetName = history.length === 0 ? "Email" : history.length === 1 ? "Password" : "Log in";
    const index = elements.findIndex((element) => element.name === targetName);
    if (history.length < 2) {
      return { kind: "fill", index, value: history.length === 0 ? "{{email}}" : "{{password}}" };
    }
    return { kind: "click", index };
  },
  async judge(_goal: string, pageText: string) {
    return { passed: pageText.includes("Dashboard"), reason: "Dashboard visibility" };
  },
  async extract(_instruction: string, pageText: string) {
    return { value: pageText.includes("Dashboard") ? "Dashboard" : "" };
  },
};
const url = pathToFileURL(resolve("examples/login.html")).href;

async function run(file: string, password: string) {
  const agent = new Agent(await BrowserSession.launch(), fake, await new ActionCache(file).load(),
    { email: "user@example.com", password });
  try {
    await agent.goto(url);
    await agent.act("Enter {{email}} in the email field");
    await agent.act("Enter {{password}} in the password field");
    await agent.act("Click the login button");
    await agent.expectText("Dashboard");
    return agent.stats;
  } finally { await agent.close(); }
}

async function runGoal(file: string) {
  const agent = new Agent(await BrowserSession.launch(), goalFake, await new ActionCache(file).load(),
    { email: "user@example.com", password: "demo123" });
  try {
    await agent.goto(url);
    await agent.complete("Sign in with {{email}} and {{password}} until Dashboard is visible");
    return agent.stats;
  } finally { await agent.close(); }
}

describe("verified replay", () => {
  it("replays without the model and stores no secrets", async () => {
    const file = join(await mkdtemp(join(tmpdir(), "e2e-")), "cache.json");
    expect(await run(file, "demo123")).toMatchObject({ modelCalls: 3, cacheHits: 0 });
    expect(await run(file, "demo123")).toMatchObject({ modelCalls: 0, cacheHits: 3 });
    const saved = await readFile(file, "utf8");
    expect(saved).not.toContain("demo123");
    expect(saved).not.toContain("user@example.com");
  }, 30_000);

  it("fails on a wrong password and does not keep the broken action", async () => {
    const file = join(await mkdtemp(join(tmpdir(), "e2e-")), "cache.json");
    await run(file, "demo123");
    await expect(run(file, "wrong")).rejects.toThrow();
    expect(Object.keys(JSON.parse(await readFile(file, "utf8")))).toHaveLength(2);
  }, 30_000);

  it("does not cache actions from a failed first run", async () => {
    const file = join(await mkdtemp(join(tmpdir(), "e2e-")), "cache.json");
    await expect(run(file, "wrong")).rejects.toThrow();
    expect(await readFile(file, "utf8")).toBe("{}");
  }, 30_000);

  it("waits for text and extracts visible values", async () => {
    const agent = new Agent(await BrowserSession.launch(), fake, new ActionCache(), {
      email: "user@example.com",
      password: "demo123",
    });
    try {
      await agent.goto(url);
      await agent.act("Enter {{email}} in the email field");
      await agent.act("Enter {{password}} in the password field");
      await agent.act("Click the login button");
      await agent.waitFor("Dashboard");
      await agent.expectText("Dashboard");
      await expect(agent.extract({ instruction: "Extract the page heading" }))
        .resolves.toBe("Dashboard");
    } finally {
      await agent.close();
    }
  }, 30_000);

  it("completes multi-action goals and replays only after the goal is verified", async () => {
    const file = join(await mkdtemp(join(tmpdir(), "e2e-")), "goal-cache.json");
    expect(await runGoal(file)).toMatchObject({ modelCalls: 7, cacheHits: 0 });
    expect(await runGoal(file)).toMatchObject({ modelCalls: 4, cacheHits: 3 });
    const saved = await readFile(file, "utf8");
    expect(saved).not.toContain("demo123");
    expect(saved).not.toContain("user@example.com");
  }, 30_000);

  it("does not cache actions when a goal misses its action limit", async () => {
    const file = join(await mkdtemp(join(tmpdir(), "e2e-")), "goal-cache.json");
    const agent = new Agent(await BrowserSession.launch(), goalFake, await new ActionCache(file).load(),
      { email: "user@example.com", password: "demo123" });
    try {
      await agent.goto(url);
      await expect(agent.complete(
        "Sign in with {{email}} and {{password}} until Dashboard is visible",
        { maxActions: 2, expectedText: "Dashboard" },
      )).rejects.toThrow(/goal not reached within 2 actions/i);
      expect(await readFile(file, "utf8")).toBe("{}");
    } finally {
      await agent.close();
    }
  }, 30_000);
});
