import { useCallback, useEffect, useState, type FormEvent } from "react";

type User = { id: string; email: string };
type ProviderId = "groq" | "openai" | "openrouter";
type Run = {
  id: string;
  targetUrl: string;
  instruction: string;
  provider: ProviderId;
  model: string;
  status: "queued" | "running" | "passed" | "failed";
  result?: string;
  createdAt: string;
  completedAt?: string;
};

const apiBase = (import.meta.env.VITE_API_URL ?? "").replace(/\/$/, "");

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${apiBase}${path}`, {
    ...init,
    credentials: apiBase ? "include" : "same-origin",
    headers: { "Content-Type": "application/json", ...init?.headers },
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error || `Request failed (${response.status})`);
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

function Icon({ name }: { name: string }) {
  const common = { width: 18, height: 18, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  if (name === "play") return <svg {...common}><path d="m8 5 11 7-11 7z" /></svg>;
  if (name === "globe") return <svg {...common}><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a15 15 0 0 1 0 18M12 3a15 15 0 0 0 0 18" /></svg>;
  if (name === "key") return <svg {...common}><circle cx="8" cy="15" r="4" /><path d="m11 12 9-9m-4 4 3 3m-6-1 3 3" /></svg>;
  if (name === "history") return <svg {...common}><path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5m4-1v5l3 2" /></svg>;
  return <svg {...common}><path d="M12 3v18M3 12h18" /></svg>;
}

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [authMode, setAuthMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [provider, setProvider] = useState<ProviderId>("groq");
  const [configuredProviders, setConfiguredProviders] = useState<ProviderId[]>([]);
  const [models, setModels] = useState<string[]>([]);
  const [model, setModel] = useState("");
  const [url, setUrl] = useState("");
  const [instruction, setInstruction] = useState("");
  const [expectedText, setExpectedText] = useState("");
  const [completeGoal, setCompleteGoal] = useState(false);
  const [runs, setRuns] = useState<Run[]>([]);
  const [selectedRunId, setSelectedRunId] = useState("");
  const [selectedRun, setSelectedRun] = useState<Run | null>(null);
  const [frameVersion, setFrameVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const providerLabel = provider === "openrouter"
    ? "OpenRouter"
    : provider === "openai"
      ? "OpenAI"
      : "Groq";
  const keyPortal = provider === "groq"
    ? "https://console.groq.com/keys"
    : provider === "openai"
      ? "https://platform.openai.com/api-keys"
      : "https://openrouter.ai/keys";

  const loadRuns = useCallback(async () => {
    const result = await request<{ runs: Run[] }>("/api/runs");
    setRuns(result.runs);
  }, []);

  const loadModels = useCallback(async (selectedProvider: ProviderId) => {
    setError("");
    try {
      const result = await request<{ models: string[] }>(`/api/models?provider=${selectedProvider}`);
      setModels(result.models);
      setModel((current) => current && result.models.includes(current) ? current : result.models[0] || "");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load models");
    }
  }, []);

  useEffect(() => {
    request<{ user: User; configuredProviders: ProviderId[] }>("/api/auth/me")
      .then(async (result) => {
        setUser(result.user);
        setConfiguredProviders(result.configuredProviders);
        await loadRuns();
        if (result.configuredProviders.includes(provider)) await loadModels(provider);
      })
      .catch(() => undefined);
  }, [loadModels, loadRuns, provider]);

  useEffect(() => {
    if (!selectedRunId) return;
    let active = true;
    const refresh = async () => {
      try {
        const result = await request<{ run: Run }>(`/api/runs/${selectedRunId}`);
        if (!active) return;
        setSelectedRun(result.run);
        setFrameVersion((value) => value + 1);
        if (["queued", "running"].includes(result.run.status)) {
          window.setTimeout(refresh, 1200);
        } else {
          await loadRuns();
        }
      } catch (e) {
        if (active) setError(e instanceof Error ? e.message : "Could not refresh run");
      }
    };
    void refresh();
    return () => { active = false; };
  }, [selectedRunId, loadRuns]);

  async function submitAuth(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const endpoint = authMode === "login" ? "/api/auth/login" : "/api/auth/register";
      const result = await request<{ user: User }>(endpoint, {
        method: "POST",
        body: JSON.stringify({ email, password }),
      });
      if (authMode === "register") {
        // Registration creates a server session for API consistency, but the UI
        // requires an explicit sign-in before entering the workspace.
        await request("/api/auth/logout", { method: "POST" });
        setAuthMode("login");
        setEmail("");
        setPassword("");
        setNotice("Account created successfully. Sign in to continue.");
      } else {
        setUser(result.user);
        setNotice("");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not sign in");
    } finally {
      setBusy(false);
    }
  }

  async function saveKey(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await request("/api/settings/provider-key", {
        method: "PUT",
        body: JSON.stringify({ provider, apiKey }),
      });
      setApiKey("");
      setConfiguredProviders((current) => current.includes(provider) ? current : [...current, provider]);
      setNotice(`${provider} key saved securely. Loading available models…`);
      await loadModels(provider);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save provider API key");
    } finally {
      setBusy(false);
    }
  }

  async function removeKey() {
    setBusy(true);
    setError("");
    try {
      await request(`/api/settings/provider-key?provider=${provider}`, { method: "DELETE" });
      setConfiguredProviders((current) => current.filter((item) => item !== provider));
      setModels([]);
      setModel("");
      setNotice(`${provider} API key removed.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not remove provider API key");
    } finally {
      setBusy(false);
    }
  }

  async function startRun(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await request<{ id: string }>("/api/runs", {
        method: "POST",
        body: JSON.stringify({
          url,
          instruction,
          expectedText: expectedText || undefined,
          completeGoal,
          provider,
          model,
        }),
      });
      setSelectedRunId(result.id);
      setSelectedRun(null);
      await loadRuns();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not start run");
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    await request("/api/auth/logout", { method: "POST" });
    setUser(null);
    setConfiguredProviders([]);
    setModels([]);
    setRuns([]);
    setSelectedRun(null);
    setSelectedRunId("");
  }

  if (!user) {
    return (
      <main className="auth-page">
        <div className="auth-orb orb-one" /><div className="auth-orb orb-two" />
        <section className="auth-card">
          <div className="brand"><span className="brand-mark"><Icon name="play" /></span><span>Browser<span className="brand-light">Pilot</span></span></div>
          <p className="eyebrow">AI BROWSER TESTING</p>
          <h1>{authMode === "login" ? "Welcome back" : "Create your workspace"}</h1>
          <p className="muted">{authMode === "login" ? "Sign in to run and inspect your browser tests." : "Your browser testing workspace starts here."}</p>
          <form onSubmit={submitAuth} className="stack-form">
            <label>Email address<input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@company.com" /></label>
            <label>Password<input type="password" autoComplete={authMode === "login" ? "current-password" : "new-password"} required minLength={authMode === "register" ? 12 : 1} value={password} onChange={(e) => setPassword(e.target.value)} placeholder={authMode === "register" ? "At least 12 characters" : "Your password"} /></label>
            {error && <div className="alert error">{error}</div>}
            {notice && <div className="alert success">{notice}</div>}
            <button className="primary full" disabled={busy}>{busy ? "Please wait…" : authMode === "login" ? "Sign in" : "Create account"}<span>→</span></button>
          </form>
          <p className="auth-switch">{authMode === "login" ? "New to BrowserPilot?" : "Already have an account?"} <button className="text-button" onClick={() => { setError(""); setAuthMode(authMode === "login" ? "register" : "login"); }}>{authMode === "login" ? "Create an account" : "Sign in"}</button></p>
          <p className="auth-foot">Connect a provider and choose from its available models after signing in.</p>
        </section>
      </main>
    );
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand"><span className="brand-mark"><Icon name="play" /></span><span>mini<span className="brand-light">-e2e</span></span><span className="topbar-divider" /><span className="workspace-label">Workspace</span></div>
        <div className="topbar-right"><span className="status-dot" />{user.email}<button className="quiet-button" onClick={signOut}>Sign out</button></div>
      </header>
      <main className="dashboard">
        <div className="page-heading">
          <div><p className="eyebrow">TEST AUTOMATION WORKSPACE</p><h1>Browser runs, <span>in plain sight.</span></h1><p className="muted">Describe an action, choose a model, and watch it happen in a live browser preview.</p></div>
          <div className="secure-pill"><span>●</span> Remote Chromium session</div>
        </div>
        {error && <div className="alert error global-alert">{error}<button onClick={() => setError("")}>×</button></div>}
        {notice && <div className="alert success global-alert">{notice}<button onClick={() => setNotice("")}>×</button></div>}
        <div className="workspace-grid">
          <section className="panel run-panel">
            <div className="panel-heading"><div className="icon-tile"><Icon name="play" /></div><div><h2>New browser run</h2><p>Configure and launch a test</p></div><span className="step-count">01 / SETUP</span></div>
            <div className="run-form">
                <form className="provider-settings" onSubmit={saveKey}>
                  <label>LLM provider
                    <select value={provider} onChange={(event) => {
                      const next = event.target.value as ProviderId;
                      setProvider(next);
                      setModels([]);
                      setModel("");
                      if (configuredProviders.includes(next)) void loadModels(next);
                    }}>
                      <option value="groq">Groq</option>
                      <option value="openai">OpenAI</option>
                      <option value="openrouter">OpenRouter</option>
                    </select>
                  </label>
                  <div className="provider-row">
                    <div className="provider-logo">{provider === "groq" ? "G" : provider === "openai" ? "O" : "R"}</div>
                    <div className="provider-copy"><strong>{providerLabel}</strong><span>Your API key is used for your runs</span></div>
                    {configuredProviders.includes(provider) && <span className="connected-badge"><i /> Key saved</span>}
                  </div>
                  <label>Provider API key
                    <input type="password" autoComplete="new-password" value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder={configuredProviders.includes(provider) ? "Saved securely — enter a replacement" : "Paste your provider API key"} required minLength={20} />
                  </label>
                  <div className="key-actions">
                    <button className="primary" disabled={busy || apiKey.length < 20}>{busy ? "Saving…" : configuredProviders.includes(provider) ? "Replace key" : "Save key & load models"}</button>
                    {configuredProviders.includes(provider) && <button className="quiet-button remove-key" type="button" disabled={busy} onClick={removeKey}>Remove key</button>}
                  </div>
                  <p className="key-security">Keys are encrypted at rest and never returned to the dashboard. You can replace or remove them here.</p>
                  <a className="external-link" href={keyPortal} target="_blank" rel="noreferrer">Get {provider === "groq" ? "a" : "an"} {providerLabel} API key ↗</a>
                </form>
                <form className="run-controls" onSubmit={startRun}>
                <label>Model<select value={model} onChange={(e) => setModel(e.target.value)} required disabled={!models.length}><option value="">{models.length ? "Choose a model" : configuredProviders.includes(provider) ? "Load models to continue" : "Save a provider key first"}</option>{models.map((item) => <option key={item} value={item}>{item}</option>)}</select></label>
                {configuredProviders.includes(provider) && !models.length && <button className="secondary full" type="button" onClick={() => void loadModels(provider)}>Load available models</button>}
                <div className="form-divider" />
                <label>Website URL<div className="input-icon"><Icon name="globe" /><input type="url" required value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://your-staging-site.com" /></div></label>
                <label>What should the browser do?<textarea required rows={3} value={instruction} onChange={(e) => setInstruction(e.target.value)} placeholder="Click the sign-in button, then enter the test email…" /></label>
                <label>Verify expected text <span className="optional">OPTIONAL</span><input value={expectedText} onChange={(e) => setExpectedText(e.target.value)} placeholder="For example: Dashboard" /></label>
                <label className="goal-completion-toggle"><input type="checkbox" checked={completeGoal} onChange={(e) => setCompleteGoal(e.target.checked)} /><span>Complete the goal using up to 8 browser actions</span></label>
                <button className="primary full launch-button" disabled={busy || !model || !url || !instruction}><Icon name="play" />{busy ? "Starting browser…" : "Run in live browser"}<span>⌘ ↵</span></button>
                <p className="fine-print">Only public HTTP(S) sites are allowed. Use a staging or test environment.</p>
                </form>
            </div>
          </section>
          <section className="panel preview-panel">
            <div className="preview-heading"><div><p className="eyebrow">LIVE SESSION</p><h2>{selectedRun ? selectedRun.targetUrl : "Your browser preview"}</h2></div><div className={`run-state ${selectedRun?.status || "idle"}`}><i />{selectedRun?.status || "Ready"}</div></div>
            <div className="browser-window">
              <div className="browser-chrome"><div className="traffic-lights"><i /><i /><i /></div><div className="address-bar"><Icon name="globe" /><span>{selectedRun?.targetUrl || "Waiting for a run to start"}</span><span className="lock">⌑</span></div><span className="browser-menu">•••</span></div>
              <div className={`browser-viewport ${selectedRun ? "" : "empty"}`}>
                {selectedRunId && <img key={frameVersion} src={`${apiBase}/api/runs/${selectedRunId}/preview?v=${frameVersion}`} alt="Live browser session preview" />}
                {!selectedRun && <div className="preview-placeholder"><div className="preview-art"><div className="art-window"><div /><div /><div /><span className="art-cursor">↖</span></div><span className="orbit orbit-a" /><span className="orbit orbit-b" /></div><h3>Your test, happening live</h3><p>Start a run to watch the browser navigate, interact, and verify your page.</p><span className="preview-tip"><span>✦</span> Browser frames update as actions run</span></div>}
                {selectedRun && ["queued", "running"].includes(selectedRun.status) && <div className="live-indicator"><i /> LIVE</div>}
              </div>
            </div>
            {selectedRun ? <div className="run-details"><span><strong>Instruction</strong>{selectedRun.instruction}</span><span><strong>Provider / model</strong>{selectedRun.provider} · {selectedRun.model}</span><span><strong>Result</strong>{selectedRun.result || "Browser is working…"}</span></div> : <div className="preview-footer"><span><i /> Remote Chromium · Public sites only</span><span>Live preview is private to your account</span></div>}
          </section>
        </div>
        <section className="panel history-panel">
          <div className="history-heading"><div className="icon-tile subtle"><Icon name="history" /></div><div><h2>Recent runs</h2><p>Your latest browser sessions</p></div><div><button className="quiet-button" onClick={() => void loadRuns()}>Refresh ↻</button> <a className="quiet-button" href={`${apiBase}/api/reports/html`} target="_blank" rel="noreferrer">View report ↗</a></div></div>
          {runs.length ? <div className="run-list">{runs.map((run) => <button key={run.id} className={`run-row ${run.id === selectedRunId ? "selected" : ""}`} onClick={() => setSelectedRunId(run.id)}><span className={`run-icon ${run.status}`}><Icon name="play" /></span><span className="run-meta"><strong>{run.instruction}</strong><small>{run.targetUrl} · {new Date(run.createdAt).toLocaleString()}</small></span><span className={`run-state compact ${run.status}`}><i />{run.status}</span><span className="row-chevron">›</span></button>)}</div> : <div className="empty-history">Your completed browser runs will appear here.</div>}
        </section>
        <footer className="app-footer"><span>BrowserPilot <b>·</b> AI-powered browser testing</span><span>Keys encrypted at rest <b>·</b> Your runs stay private</span></footer>
      </main>
    </div>
  );
}
