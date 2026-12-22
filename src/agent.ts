import { createHash } from "node:crypto";
import { BrowserSession } from "./browser.js";
import { ActionCache, type CachedAction } from "./cache.js";
import { OpenAIProvider, type ActionHistoryEntry, type LLMProvider } from "./llm.js";
import { RunTrace } from "./trace.js";

export interface GoalCompletionOptions {
  maxActions?: number;
  expectedText?: string;
  onAction?: (actionNumber: number) => Promise<void>;
}

export class Agent {
  stats = { steps: 0, modelCalls: 0, cacheHits: 0 };
  readonly trace = new RunTrace();
  private pending: [string, CachedAction][] = [];
  private used: string[] = [];

  constructor(
    readonly browser: BrowserSession,
    private llm: LLMProvider,
    private cache = new ActionCache(),
    private vars: Record<string, string> = {},
  ) {}

  static async create(options: {
    provider?: "openai";
    model: string;
    apiKey?: string;
    baseUrl?: string;
    headless?: boolean;
    cacheFile?: string;
    vars?: Record<string, string>;
  }): Promise<Agent> {
    if (options.provider && options.provider !== "openai") {
      throw new Error(`Unsupported provider: ${options.provider}`);
    }
    const apiKey = options.apiKey ?? process.env.LLM_API_KEY;
    if (!apiKey) throw new Error("Set LLM_API_KEY or pass apiKey");
    const browser = await BrowserSession.launch(options.headless ?? true);
    const llm = new OpenAIProvider(options.model, apiKey, options.baseUrl);
    const cache = await new ActionCache(options.cacheFile).load();
    return new Agent(browser, llm, cache, options.vars);
  }

  async goto(url: string) { await this.browser.page.goto(url); }

  private resolve(template: string): string {
    return template.replace(/\{\{(\w+)\}\}/g, (_, k) => {
      const v = this.vars[k];
      if (v === undefined) throw new Error(`Missing variable: ${k}`);
      return v;
    });
  }

  private async execute(a: CachedAction) {
    const loc = this.browser.locate(a.target);
    if (a.kind === "click") await loc.click();
    else {
      const value = this.resolve(a.value!);
      await loc.fill(value);
      if ((await loc.inputValue()) !== value) throw new Error("Fill was not applied");
    }
  }

  /** Waits for the page to reach the recorded state. */
  private async reaches(expected: string): Promise<boolean> {
    const deadline = Date.now() + 3000;
    do {
      try { if ((await this.browser.fingerprint()) === expected) return true; }
      catch { /* page is navigating */ }
      await this.browser.page.waitForTimeout(100);
    } while (Date.now() < deadline);
    return false;
  }

  async act(instruction: string): Promise<void> {
    await this.perform(instruction);
  }

  private async perform(
    instruction: string,
    actionIndex?: number,
    history: ActionHistoryEntry[] = [],
  ): Promise<CachedAction> {
    this.stats.steps++;
    const before = await this.browser.fingerprint();
    const { origin, pathname } = new URL(this.browser.page.url());
    const keyParts = actionIndex === undefined
      ? [origin, pathname, instruction]
      : [origin, pathname, instruction, actionIndex];
    const key = createHash("sha256").update(JSON.stringify(keyParts)).digest("hex");

    const hit = this.cache.get(key);
    if (hit) {
      if (hit.before === before && (await this.browser.locate(hit.target).count()) === 1) {
        // Once executed, never re-run through the LLM: a click may have side effects.
        try {
          await this.execute(hit);
          if (!(await this.reaches(hit.after))) throw new Error("Postcondition failed after replay");
        } catch (e) {
          this.cache.delete(key);
          await this.cache.save();
          throw e;
        }
        this.stats.cacheHits++;
        this.trace.add({ type: "replay", instruction, detail: { key, target: hit.target } });
        this.used.push(key);
        return hit;
      }
      this.cache.delete(key); // stale precondition, nothing executed yet
    }

    const elements = await this.browser.elements();
    this.stats.modelCalls++;
    this.trace.add({ type: "model", instruction, detail: { actionIndex, elements: elements.length } });
    const plan = await this.llm.planAction(instruction, elements, history);
    const target = elements[plan.index];
    if (!target) throw new Error(`LLM chose a missing element: ${plan.index}`);
    // A literal value must come from the instruction, so secrets stay in vars.
    if (plan.kind === "fill" && !instruction.includes(plan.value!)) {
      throw new Error("LLM fill value is not present in the instruction");
    }
    const action: CachedAction = { kind: plan.kind, target, value: plan.value, before, after: "" };
    await this.execute(action);
    this.trace.add({ type: "action", instruction, detail: { kind: action.kind, target: action.target } });
    await this.browser.page.waitForTimeout(250);
    action.after = await this.browser.fingerprint();
    this.pending.push([key, action]);
    return action;
  }

  async complete(goal: string, options: GoalCompletionOptions = {}): Promise<void> {
    const maxActions = options.maxActions ?? 8;
    if (!Number.isInteger(maxActions) || maxActions < 1 || maxActions > 20) {
      throw new RangeError("maxActions must be an integer between 1 and 20");
    }

    const expectedText = options.expectedText ? this.resolve(options.expectedText) : undefined;
    const history: ActionHistoryEntry[] = [];
    let lastReason = "goal was not reached";
    try {
      for (let actionIndex = 0; actionIndex <= maxActions; actionIndex++) {
        let passed: boolean;
        if (expectedText) {
          passed = await this.browser.page.getByText(expectedText).first().isVisible();
          lastReason = `expected text "${options.expectedText}" ${passed ? "is visible" : "is not visible"}`;
        } else {
          this.stats.modelCalls++;
          const verdict = await this.llm.judge(goal, await this.browser.text());
          passed = verdict.passed;
          lastReason = verdict.reason;
        }

        if (passed) {
          await this.settle(true, goal);
          return;
        }
        if (actionIndex === maxActions) break;

        const action = await this.perform(goal, actionIndex, history);
        history.push({ kind: action.kind, target: action.target });
        await options.onAction?.(actionIndex + 1);
      }
      await this.settle(false, `goal not reached within ${maxActions} actions (${lastReason})`);
    } catch (error) {
      if (this.pending.length || this.used.length) await this.discard();
      throw error;
    }
  }

  private async discard(): Promise<void> {
    for (const key of this.used) this.cache.delete(key);
    this.pending = [];
    this.used = [];
    await this.cache.save();
  }

  /** A passing check is what promotes earlier actions to "verified". */
  private async settle(passed: boolean, what: string) {
    if (passed) for (const [k, a] of this.pending) this.cache.set(k, a);
    else for (const k of this.used) this.cache.delete(k);
    this.pending = [];
    this.used = [];
    await this.cache.save();
    if (!passed) throw new Error(`Assertion failed: ${what}`);
  }

  async expectText(text: string) {
    this.stats.steps++;
    const expected = this.resolve(text);
    const ok = await this.browser.page.getByText(expected).first()
      .waitFor({ state: "visible" }).then(() => true, () => false);
    await this.settle(ok, `text "${text}" not visible`);
  }

  async assert(assertion: string) {
    this.stats.steps++;
    this.stats.modelCalls++;
    const v = await this.llm.judge(assertion, await this.browser.text());
    this.trace.add({ type: "assertion", instruction: assertion, detail: v });
    await this.settle(v.passed, `${assertion} (${v.reason})`);
  }

  async waitFor(target: string, timeoutMs = 10_000): Promise<void> {
    this.stats.steps++;
    const expected = this.resolve(target);
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if ((await this.browser.page.getByText(expected).first().count()) > 0 &&
          await this.browser.page.getByText(expected).first().isVisible()) {
        await this.settle(true, `waited for "${target}"`);
        return;
      }
      await this.browser.page.waitForTimeout(100);
    }
    await this.settle(false, `timeout waiting for "${target}"`);
  }

  async extract(input: string | { instruction: string }): Promise<string> {
    this.stats.steps++;
    this.stats.modelCalls++;
    const instruction = typeof input === "string" ? input : input.instruction;
    const result = await this.llm.extract(instruction, await this.browser.text());
    return result.value;
  }

  close() { return this.browser.close(); }
}
