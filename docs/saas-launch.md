# SaaS launch checklist

## Implemented foundation

- React dashboard with account login/registration
- PostgreSQL-backed accounts, sessions, provider credentials, and runs
- Password hashing with scrypt and opaque, hashed server-side sessions
- HTTP-only, same-site session cookies
- Groq, OpenAI, and OpenRouter model discovery and BYOK key entry
- AES-256-GCM encryption for stored provider keys
- Provider key replacement/removal controls
- Authenticated run history and browser-preview endpoints
- Headless remote Chromium with screenshots refreshed in the dashboard
- URL checks and Playwright request interception that block local/private targets
- Authentication rate limiting and Helmet security headers

## Not ready for public paid launch

This code is a SaaS MVP foundation, not a fully operated production service. Before taking
customers or payments, implement and validate:

- Managed PostgreSQL backups, migration rollout, TLS, and restore drills
- A durable external job queue and isolated per-run browser containers
- Network-level egress controls; application DNS checks alone cannot completely prevent
  DNS rebinding or browser-based SSRF
- A real-time video/WebRTC stream if frame polling is not sufficient
- Email verification, password reset, account deletion, and abuse reporting
- Billing, plan enforcement, usage limits, and provider-cost controls
- Structured audit events, log redaction, metrics, tracing, and alerting
- CAPTCHA or another signup abuse control
- Region/privacy disclosures, retention policies, and key-rotation procedures
- Load, penetration, and recovery testing in the intended hosting environment

The current browser worker and preview frames are in-process. Use one server instance only
for evaluation; horizontal scaling or process restarts can interrupt active runs and lose
the current preview frame. Do not expose this deployment to untrusted users before the
isolation and queue work above is complete.

## Required production environment

- `SUPABASE_DATABASE_URL` or `DATABASE_URL`: private PostgreSQL connection string; use a
  direct or session-mode Supabase connection for the advisory-locked migration runner
- `SUPABASE_DB_SSL_ROOT_CERT`: Supabase database CA certificate path when using Supabase
  in production, or `SUPABASE_DB_SSL_ROOT_CERT_BASE64` containing its base64-encoded PEM
- `APP_ENCRYPTION_KEY`: base64-encoded random 32-byte key, stored in a secrets manager
- `NODE_ENV=production`: enables secure cookies and production response headers
- `PORT`: application port

Never log or return provider keys. Back up `APP_ENCRYPTION_KEY` securely; without it,
stored provider credentials cannot be decrypted.
