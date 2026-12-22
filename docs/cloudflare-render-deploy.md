# Free demo deployment

Use Cloudflare Pages for the Vite dashboard, Render for the persistent Express + Playwright
API, and Supabase for PostgreSQL.

## 1. Prepare the repository

```powershell
git add .
git commit -m "Prepare Cloudflare Pages and Render deployment"
git push origin main
```

## 2. Create the database

Create a Supabase project and copy its PostgreSQL **session pooler** connection string. Keep it
private; it will be a Render secret.

Generate the application encryption key locally:

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
```

## 3. Deploy the API to Render

1. Open [Render](https://render.com) and choose **New → Blueprint**.
2. Select this GitHub repository. Render detects `render.yaml` and the Dockerfile.
3. Set these secret environment variables when prompted:

```text
DATABASE_URL=<Supabase session-pooler URL>
APP_ENCRYPTION_KEY=<generated base64 key>
FRONTEND_ORIGIN=https://<your-pages-project>.pages.dev
```

4. Deploy and wait for the health check:

```text
https://<your-render-service>.onrender.com/api/health
```

## 4. Deploy the dashboard to Cloudflare Pages

1. Open **Cloudflare Dashboard → Workers & Pages → Create → Pages → Connect to Git**.
2. Select this repository.
3. Configure:

```text
Root directory: apps/web
Build command: npm run build
Build output directory: dist
```

4. Add the Pages environment variable:

```text
VITE_API_URL=https://<your-render-service>.onrender.com
```

5. Deploy. Copy the generated `pages.dev` URL and update Render’s `FRONTEND_ORIGIN` with it.

## 5. Verify

Open the Pages URL, create an account, save a provider key, and start a run. The API and
browser worker remain on Render; only the static React dashboard is on Cloudflare.

Free hosting caveats: Render can sleep when idle, Cloudflare Pages does not run the persistent
Playwright server, and Supabase/Render free limits are intended for demos rather than public
multi-tenant production.

The production session cookie is `SameSite=None; Secure` so the Cloudflare dashboard can call
the Render API across origins. Keep `FRONTEND_ORIGIN` restricted to the exact dashboard URL.
