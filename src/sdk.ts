import { Agent } from "./agent.js";
import { BrowserSession } from "./browser.js";
import { MultiAgentCoordinator } from "./multi-agent.js";
import { OpenAIProvider } from "./llm.js";

export interface BrowserPilotRunOptions {
  url: string;
  goal: string;
  expectedText?: string;
  verify?: string;
  model: string;
  apiKey: string;
  baseUrl?: string;
  headless?: boolean;
  maxActions?: number;
  vars?: Record<string, string>;
  onEvent?: (event: unknown) => void;
}

/** Public TypeScript entry point for embedding BrowserPilot in test suites and CI. */
export class BrowserPilot {
  static async run(options: BrowserPilotRunOptions) {
    const browser = await BrowserSession.launch(options.headless ?? true);
    const provider = new OpenAIProvider(options.model, options.apiKey, options.baseUrl);
    const agent = new Agent(browser, provider, undefined, options.vars ?? {});
    const coordinator = new MultiAgentCoordinator(options.goal);
    if (options.onEvent) coordinator.on("event", options.onEvent);
    try {
      await agent.goto(options.url);
      const result = await coordinator.runBrowserGoal(agent, {
        expectedText: options.expectedText,
        verify: options.verify,
        maxActions: options.maxActions,
      });
      return { ...result, tokens: provider.tokens, trace: coordinator.snapshot() };
    } finally {
      await agent.close();
    }
  }
}

export { Agent } from "./agent.js";
export { MultiAgentCoordinator } from "./multi-agent.js";
