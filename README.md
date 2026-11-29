# Happy Home Field Service

Job-management app for Happy Home Appliance Repairs (Pty) Ltd. See `GLOSSARY.md` for the domain language, `docs/adr/` for architecture decisions, and the v1 spec in GitHub issue #1.

It is a TypeScript web app, installable to a phone's home screen, running on Cloudflare: Workers (API), D1 (database) and R2 (photos). See ADR 0004.

## Layout

- `src/worker/`: the API (Hono on a Cloudflare Worker). `app.ts` builds the API from a set of adapters; `index.ts` is the deployed entry point.
- `src/worker/adapters/`: interfaces for outside systems (Zoho Books, Bigin, email, maps). Production uses real adapters as each integration ticket lands.
- `src/web/`: the installable web app (React, built by Vite into `dist/`, served by the Worker).
- `migrations/`: D1 database migrations, applied in order.
- `test/server/`: **Seam 1** tests. Real requests against the API, running in the Workers runtime with a real local D1 database. Outside systems are recording fakes (`test/support/fakes.ts`).
- `test/modules/`: **Seam 2** tests. Pure domain modules such as the Warranty Claim builder, run in plain Node.

## Run locally

```bash
npm install
cp .dev.vars.example .dev.vars
npm run dev
```

This builds the web app, applies migrations to a local database, and serves everything at http://localhost:8787. With `.dev.vars` copied, emails (including sign-in codes) are printed in the terminal instead of being sent.

Create the first (owner) account once:

```bash
curl -X POST http://localhost:8787/api/setup -H 'x-setup-token: dev-setup-token' -H 'content-type: application/json' -d '{"name":"Your name","email":"you@example.com"}'
```

Then open the app and sign in with that email.

## Test

```bash
npm run typecheck
npm test
```

CI runs typecheck, tests and build on every push.

## Deploy

This app deploys as its own Cloudflare Worker named `happyhome-field`, with its own database and photo bucket. It does not touch the Happy Home website, which lives in a different repository (`deanlp/happy`) and deploys as a different Worker (`happyhome`). Deploying only ever updates the Worker named in `wrangler.jsonc`, so never rename this one to `happyhome`.

### Option A: Cloudflare builds and deploys from GitHub (recommended)

Every push to the production branch is built and deployed automatically, and the database migrations are applied as part of it.

**One-time set-up in the Cloudflare dashboard:**

1. **Storage & Databases → D1 SQL database → Create database**, named `happyhome-field`. Copy its **Database ID** into `wrangler.jsonc` and commit it (already done: `e3fbc5ce-…`).
2. **Storage & Databases → R2 object storage → Create bucket**, named `happyhome-field-photos`.
3. **Workers & Pages → Create application → Workers → Hello World**, named exactly `happyhome-field`, then Deploy. (Creating the Worker first guarantees its name matches `wrangler.jsonc`; a mismatch fails the build.)
4. On that Worker: **Settings → Builds → Connect**, choose GitHub and the `fieldserviceapp` repository. Allow Cloudflare's GitHub app access to that repository when GitHub asks.
5. Under **Build configuration**:
   - Production branch: `claude/happy-heisenberg-2eu0z9` (or `main` once it exists)
   - Build command: `npm run build`
   - Deploy command: `npm run deploy:ci`
   - Turn **Preview builds** off.
6. The build uses an API token Cloudflare creates for you, which does not include D1 by default. In **My Profile → API Tokens**, edit the token Cloudflare made for this build and add **Account → D1 → Edit**.
7. Save, then push any commit (or retry the build) to run the first deploy.
8. **Settings → Variables and secrets** on the Worker: add these as **Secret** (not plain text) so they survive deploys: `SETUP_TOKEN` (any long random string), `RESEND_API_KEY`, `MAIL_FROM` (e.g. `Happy Home <noreply@send.yourdomain.co.za>`). Email set-up is in `docs/research/email-provider.md`.

The Node version is pinned to 22 by `.node-version`.

### Option B: deploy from your computer

You need Node 22 and Git. After `npm install`:

1. `npx wrangler login`
2. `npx wrangler d1 create happyhome-field`, then put the printed `database_id` into `wrangler.jsonc` and commit it (already done for the live database).
3. `npx wrangler r2 bucket create happyhome-field-photos`
4. `npm run deploy`
5. `npx wrangler secret put SETUP_TOKEN`, then `RESEND_API_KEY`, then `MAIL_FROM`.

### Create the owner account (once, either way)

Using your live address (shown on the Worker's page, like `https://happyhome-field.<your-subdomain>.workers.dev`) and your `SETUP_TOKEN`:

```bash
curl -X POST https://happyhome-field.<your-subdomain>.workers.dev/api/setup -H 'x-setup-token: <your SETUP_TOKEN>' -H 'content-type: application/json' -d '{"name":"Your name","email":"you@example.com"}'
```

After this, setup refuses to run again. Then open the address on a phone, sign in, and add Technicians under Users. On Android, use the browser menu: "Add to Home screen".
