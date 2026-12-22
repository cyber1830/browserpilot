# BrowserPilot

BrowserPilot is an AI-powered end-to-end browser testing agent. Natural-language steps become
Playwright actions, outcomes are verified, and successful actions are replayed from a local
cache without calling the model again.

The repository also includes an early hosted-SaaS foundation: account sessions, encrypted
BYOK credentials for Groq, OpenAI, and OpenRouter, dynamic model discovery, and a private
remote browser preview. SaaS deployment
is not yet production-ready; review [the launch checklist](./docs/saas-launch.md) before
exposing it to customers.

## Features

- Chromium automation through Playwright
- OpenAI-compatible tool-calling providers
- `complete`, `act`, `assert`, `waitFor`, `extract`, and `expectText`
- Bounded multi-action goal completion with verified-only replay
- Verified action replay with page fingerprints
- Placeholder variables for safe secret handling
- SQLite run and step history
- JSON action cache
- Scenario reports and failure screenshots
- Repeat runs and benchmark summaries
- Hosted dashboard with account login and provider/model selection
- Encrypted-at-rest Groq, OpenAI, and OpenRouter API keys
- Private, polling-based remote browser preview
- CLI commands: `run`, `replay`, `init`, `report`, `doctor`, `benchmark`

## Install

```powershell
npm ci
npx playwright install chromium
npm run build
npm test
```

## Run the SaaS dashboard locally

The dashboard requires a PostgreSQL database and a provider API key entered through the UI.
Start the local development database and copy `.env.example` to `.env`:

```powershell
docker compose up -d postgres
Copy-Item .env.example .env
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
```

Paste the generated key into `APP_ENCRYPTION_KEY` in `.env`, then load the environment and
start both servers:

```powershell
Get-Content .env | ForEach-Object {
  if ($_ -match '^(?<key>[^#][^=]*)=(?<value>.*)$') {
    [Environment]::SetEnvironmentVariable($matches.key, $matches.value)
  }
}
npm run dev
```

Open `http://localhost:5173`, create an account, save your Groq key, choose a model, and
launch a run. Browser frames appear inside the dashboard. Keys are never displayed back
after saving, but they can be replaced or removed from the provider settings. Keep secrets
in `.env`; do not commit them.

### Use Supabase PostgreSQL

Create a Supabase project, copy its PostgreSQL connection URI from **Project Settings >
Database > Connection string**, and set it as `SUPABASE_DATABASE_URL` in `.env`. The app
automatically applies its SQL migrations at startup. Use the direct connection URI or a
session-mode pooler URI; transaction-mode poolers do not support the session-level
advisory lock used by migrations. For production, download the database CA certificate
from **Project Settings > Database > SSL Configuration** and set its file path in
`SUPABASE_DB_SSL_ROOT_CERT`; local development uses encrypted TLS without certificate
verification. Keep the URI private and do not use a Supabase `service_role` key in the
browser. Supabase Auth and Storage are not required by this app: account sessions and
encrypted provider credentials are currently handled by the existing server and PostgreSQL
schema.

## Configure

Copy `.env.example` to `.env` and set an OpenAI-compatible API key and model:

```text
LLM_API_KEY=your-key
LLM_MODEL=your-model
LLM_BASE_URL=https://api.openai.com/v1
DEMO_EMAIL=user@example.com
DEMO_PASSWORD=demo123
```

In PowerShell, load `.env` values before running a command:

```powershell
Get-Content .env | ForEach-Object {
  if ($_ -match '^(?<key>[^#][^=]*)=(?<value>.*)$') {
    [Environment]::SetEnvironmentVariable($matches.key, $matches.value)
  }
}
```

## Run

```powershell
npm run e2e
npx tsx src/cli.ts run examples/login.json --repeat 2
npx tsx src/cli.ts replay examples/login.json
npx tsx src/cli.ts report
npx tsx src/cli.ts doctor
npx tsx src/cli.ts benchmark evals/scenarios/login.json
```

Use `--headed` for visible browser execution.

## Scenario format

```json
{
  "name": "Login smoke test",
  "url": "login.html",
  "vars": {
    "email": "DEMO_EMAIL",
    "password": "DEMO_PASSWORD"
  },
  "steps": [
    { "complete": "Sign in with {{email}} and {{password}} until Dashboard is visible" }
  ]
}
```

`complete` checks the goal after each action and stops after at most eight browser actions
by default. A goal can be verified by the model or, in the dashboard, by supplying expected
text. Actions are cached only after the goal passes.

Variables are resolved from environment variables. Cache entries store placeholders such
as `{{password}}`, never resolved secret values.

## Replay safety

- Actions are cached only after a later `expectText` or `assert` passes.
- Replay requires the same path and interactive-element fingerprint.
- Replay requires exactly one matching element.
- Replay validates the recorded postcondition fingerprint.
- An executed replay is never silently retried.
- Failed assertions invalidate used cached actions.

## Public API

```ts
const agent = await Agent.create(...) // provider/runtime factory can be used by integrations
await agent.act("Open the login page")
await agent.act("Enter {{email}} in the email field")
await agent.click? // use natural-language act
await agent.assert("Dashboard should be visible")
await agent.waitFor("Welcome message")
const name = await agent.extract({ instruction: "Extract the logged-in user's name" })
await agent.close()
```

The current browser implementation supports click and fill actions on buttons, links,
textboxes, checkboxes, and comboboxes.

## Storage

- `.mini-e2e/cache.json`: verified action replay data
- `.mini-e2e/history.sqlite`: run and step history
- `.mini-e2e/reports/`: failure screenshots

These paths are local and ignored by Git.

## Development

```powershell
npm run build
npm test
npm run doctor
```
