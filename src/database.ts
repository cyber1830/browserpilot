import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import Database from "better-sqlite3";

export interface TestRunRecord {
  id: number;
  goal: string;
  status: "running" | "passed" | "failed";
  startedAt: string;
  completedAt?: string;
  totalSteps: number;
  passedSteps: number;
  failedSteps: number;
  totalTokens: number;
  modelCalls: number;
  durationMs: number;
  cacheHits: number;
}

export interface TestStepRecord {
  sequence: number;
  action: string;
  input: string;
  output: string;
  status: "passed" | "failed";
  durationMs: number;
  cacheHit: boolean;
  error?: string;
}

export class RunDatabase {
  readonly db: Database.Database;

  constructor(file = ".browserpilot/history.sqlite") {
    mkdirSync(dirname(file), { recursive: true });
    this.db = new Database(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS test_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        goal TEXT NOT NULL,
        status TEXT NOT NULL,
        started_at TEXT NOT NULL,
        completed_at TEXT,
        total_steps INTEGER NOT NULL DEFAULT 0,
        passed_steps INTEGER NOT NULL DEFAULT 0,
        failed_steps INTEGER NOT NULL DEFAULT 0,
        total_tokens INTEGER NOT NULL DEFAULT 0,
        model_calls INTEGER NOT NULL DEFAULT 0,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        cache_hits INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS test_steps (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id INTEGER NOT NULL,
        sequence INTEGER NOT NULL,
        action TEXT NOT NULL,
        input TEXT NOT NULL,
        output TEXT NOT NULL,
        status TEXT NOT NULL,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        cache_hit INTEGER NOT NULL DEFAULT 0,
        error TEXT,
        FOREIGN KEY(run_id) REFERENCES test_runs(id) ON DELETE CASCADE
      );
    `);
  }

  start(goal: string): number {
    const result = this.db.prepare(
      "INSERT INTO test_runs (goal,status,started_at) VALUES (?, 'running', ?)",
    ).run(goal, new Date().toISOString());
    return Number(result.lastInsertRowid);
  }

  addStep(runId: number, step: TestStepRecord): void {
    this.db.prepare(`
      INSERT INTO test_steps
        (run_id,sequence,action,input,output,status,duration_ms,cache_hit,error)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      runId, step.sequence, step.action, step.input, step.output, step.status,
      step.durationMs, step.cacheHit ? 1 : 0, step.error ?? null,
    );
  }

  finish(runId: number, update: Partial<Omit<TestRunRecord, "id" | "goal" | "startedAt">>): void {
    const columns = {
      status: "status",
      completedAt: "completed_at",
      totalSteps: "total_steps",
      passedSteps: "passed_steps",
      failedSteps: "failed_steps",
      totalTokens: "total_tokens",
      modelCalls: "model_calls",
      durationMs: "duration_ms",
      cacheHits: "cache_hits",
    } as const;
    const entries = Object.entries(update).filter(([key]) => key in columns);
    if (!entries.length) return;
    const set = entries.map(([key]) => `${columns[key as keyof typeof columns]} = ?`).join(", ");
    const values = entries.map(([key, value]) => {
      if (key === "completedAt" && value) return value;
      return value;
    });
    this.db.prepare(`UPDATE test_runs SET ${set} WHERE id = ?`).run(...values, runId);
  }

  list(limit = 20): TestRunRecord[] {
    const rows = this.db.prepare(`
      SELECT id,goal,status,started_at AS startedAt,completed_at AS completedAt,
             total_steps AS totalSteps,passed_steps AS passedSteps,
             failed_steps AS failedSteps,total_tokens AS totalTokens,
             model_calls AS modelCalls,duration_ms AS durationMs,
             cache_hits AS cacheHits
      FROM test_runs ORDER BY id DESC LIMIT ?
    `).all(limit) as TestRunRecord[];
    return rows;
  }

  close(): void { this.db.close(); }
}
