import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { RunDatabase } from "../src/database.js";
import { ScenarioSchema, summarize } from "../src/evaluator.js";

describe("persistence and evaluation", () => {
  it("accepts goal-completion steps in scenarios", () => {
    const scenario = ScenarioSchema.parse({
      url: "https://example.com",
      steps: [{ complete: "Reach the dashboard" }],
    });
    expect(scenario.steps).toEqual([{ complete: "Reach the dashboard" }]);
  });

  it("stores run and step history in SQLite", () => {
    const dir = mkdtempSync(join(tmpdir(), "e2e-db-"));
    const db = new RunDatabase(join(dir, "history.sqlite"));
    const id = db.start("login");
    db.addStep(id, {
      sequence: 1,
      action: "act",
      input: '{"act":"Click login"}',
      output: "{}",
      status: "passed",
      durationMs: 12,
      cacheHit: true,
    });
    db.finish(id, {
      status: "passed",
      completedAt: new Date().toISOString(),
      totalSteps: 1,
      passedSteps: 1,
      failedSteps: 0,
      totalTokens: 10,
      modelCalls: 0,
      durationMs: 12,
      cacheHits: 1,
    });
    expect(db.list()[0]).toMatchObject({ goal: "login", status: "passed", cacheHits: 1 });
    db.close();
  });

  it("summarizes benchmark results", () => {
    const summary = summarize([
      { scenario: "a", passed: true, durationMs: 100, modelCalls: 2, cacheHits: 1, tokens: 20, steps: 3 },
      { scenario: "b", passed: false, durationMs: 300, modelCalls: 4, cacheHits: 0, tokens: 40, steps: 4 },
    ]);
    expect(summary).toMatchObject({
      runs: 2,
      passed: 1,
      failed: 1,
      successRate: 0.5,
      averageDurationMs: 200,
      averageModelCalls: 3,
      averageCacheHits: 0.5,
      totalTokens: 60,
    });
  });
});
