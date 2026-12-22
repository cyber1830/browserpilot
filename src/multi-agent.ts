import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import type { Agent } from "./agent.js";

export type AgentRole = "planner" | "executor" | "verifier" | "recovery";
export type AgentStatus = "queued" | "running" | "passed" | "failed";

export interface AgentEvent {
  runId: string;
  role: AgentRole;
  status: AgentStatus;
  message: string;
  data?: unknown;
  at: string;
}

export interface SharedRunContext {
  runId: string;
  goal: string;
  url?: string;
  memory: Record<string, unknown>;
  history: Array<{ role: AgentRole; message: string; data?: unknown }>;
}

export interface AgentTask<T = unknown> {
  role: AgentRole;
  run(context: SharedRunContext): Promise<T>;
}

/** Context-aware orchestration for planner, executor, verifier and recovery agents. */
export class MultiAgentCoordinator extends EventEmitter {
  readonly context: SharedRunContext;
  private browserLock: Promise<void> = Promise.resolve();

  constructor(goal: string, runId?: string, url?: string) {
    super();
    this.context = { runId: runId ?? randomUUID(), goal, url, memory: {}, history: [] };
  }

  private emitEvent(role: AgentRole, status: AgentStatus, message: string, data?: unknown): void {
    const event: AgentEvent = { runId: this.context.runId, role, status, message, data, at: new Date().toISOString() };
    this.context.history.push({ role, message, data });
    this.emit("event", event);
  }

  /** Browser mutations are serialized; planning and verification can still be concurrent. */
  async withBrowserLock<T>(work: () => Promise<T>): Promise<T> {
    const previous = this.browserLock;
    let release!: () => void;
    this.browserLock = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try { return await work(); } finally { release(); }
  }

  async run<T>(task: AgentTask<T>): Promise<T> {
    this.emitEvent(task.role, "running", "Agent started");
    try {
      const result = await task.run(this.context);
      this.emitEvent(task.role, "passed", "Agent completed", result);
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.emitEvent(task.role, "failed", message);
      throw error;
    }
  }

  async runParallel(tasks: AgentTask[]): Promise<PromiseSettledResult<unknown>[]> {
    tasks.forEach((task) => this.emitEvent(task.role, "queued", "Agent queued"));
    return Promise.allSettled(tasks.map((task) => this.run(task)));
  }

  snapshot(): SharedRunContext { return structuredClone(this.context); }

  /** Executes a real browser goal through planner -> executor -> verifier -> recovery. */
  async runBrowserGoal(agent: Agent, options: { expectedText?: string; verify?: string; maxActions?: number } = {}) {
    await this.run({
      role: "planner",
      run: async (ctx) => {
        ctx.memory.plan = { goal: ctx.goal, expectedText: options.expectedText, maxActions: options.maxActions ?? 8 };
        return ctx.memory.plan;
      },
    });

    try {
      await this.run({
        role: "executor",
        run: async (ctx) => {
          await agent.complete(ctx.goal, { expectedText: options.expectedText, maxActions: options.maxActions });
          ctx.memory.executed = true;
          return agent.stats;
        },
      });
      if (options.verify) {
        await this.run({ role: "verifier", run: async () => agent.assert(options.verify!) });
      }
      return { passed: true, context: this.snapshot(), stats: agent.stats };
    } catch (error) {
      this.emitEvent("recovery", "running", "Attempting one recovery run");
      try {
        await this.run({
          role: "recovery",
          run: async (ctx) => {
            ctx.memory.recovered = true;
            await agent.complete(ctx.goal, { expectedText: options.expectedText, maxActions: options.maxActions ?? 8 });
            return agent.stats;
          },
        });
        return { passed: true, recovered: true, context: this.snapshot(), stats: agent.stats };
      } catch {
        this.emitEvent("recovery", "failed", error instanceof Error ? error.message : String(error));
        throw error;
      }
    }
  }

  async runBrowserStep(agent: Agent, step: { act?: string; assert?: string; expectText?: string; extract?: string }) {
    await this.run({ role: "planner", run: async (ctx) => {
      ctx.memory.step = step;
      return step;
    }});
    return this.run({ role: "executor", run: async () => {
      if (step.act) return agent.act(step.act);
      if (step.assert) return agent.assert(step.assert);
      if (step.expectText) return agent.expectText(step.expectText);
      if (step.extract) return agent.extract(step.extract);
      throw new Error("Unsupported browser step");
    }});
  }
}
