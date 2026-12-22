import { readFile } from "node:fs/promises";
import { z } from "zod";

export const ScenarioSchema = z.object({
  name: z.string().optional(),
  url: z.string(),
  vars: z.record(z.string(), z.string()).default({}),
  steps: z.array(z.union([
    z.object({ act: z.string() }).strict(),
    z.object({ complete: z.string() }).strict(),
    z.object({ assert: z.string() }).strict(),
    z.object({ expectText: z.string() }).strict(),
    z.object({ extract: z.string() }).strict(),
  ])).min(1),
});

export type Scenario = z.infer<typeof ScenarioSchema>;

export async function loadScenario(file: string): Promise<Scenario> {
  return ScenarioSchema.parse(JSON.parse(await readFile(file, "utf8")));
}

export interface BenchmarkResult {
  scenario: string;
  passed: boolean;
  durationMs: number;
  modelCalls: number;
  cacheHits: number;
  tokens: number;
  steps: number;
}

export function summarize(results: BenchmarkResult[]) {
  const count = results.length;
  const passed = results.filter((r) => r.passed).length;
  return {
    runs: count,
    passed,
    failed: count - passed,
    successRate: count ? passed / count : 0,
    averageDurationMs: count
      ? Math.round(results.reduce((sum, r) => sum + r.durationMs, 0) / count)
      : 0,
    averageModelCalls: count
      ? Number((results.reduce((sum, r) => sum + r.modelCalls, 0) / count).toFixed(2))
      : 0,
    averageCacheHits: count
      ? Number((results.reduce((sum, r) => sum + r.cacheHits, 0) / count).toFixed(2))
      : 0,
    totalTokens: results.reduce((sum, r) => sum + r.tokens, 0),
  };
}
