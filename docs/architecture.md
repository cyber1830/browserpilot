# Architecture

## Execution flow

1. The CLI loads and validates a JSON scenario.
2. The browser engine opens Chromium and captures a page fingerprint.
3. The agent checks the verified action cache.
4. On a cache miss, the LLM selects a browser action from visible role/name elements.
5. The browser executes click or fill.
6. Verification promotes actions only after `expectText` or `assert` passes.
7. The SQLite database records run and step outcomes.

## Components

- `src/browser.ts`: Playwright Chromium session and page snapshots
- `src/llm.ts`: provider abstraction and OpenAI-compatible tool calling
- `src/agent.ts`: action planning, replay, assertions, waits, extraction
- `src/cache.ts`: verified action cache and placeholder storage
- `src/database.ts`: SQLite run and step repositories
- `src/evaluator.ts`: benchmark result aggregation
- `src/cli.ts`: developer commands and scenario execution

## Cache safety

Cache keys include origin, path, and instruction. Entries include:

- original target role/name
- precondition page fingerprint
- postcondition page fingerprint
- fill template or literal action metadata

Secrets remain outside the cache. Replay uses exact role/name resolution and requires
one matching element.
