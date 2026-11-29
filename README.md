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

## Deploy (first time)

This app deploys as its own Cloudflare Worker named `happyhome-field`, with its own database and photo bucket. It does not touch the Happy Home website, which lives in a different repository (`deanlp/happy`) and deploys as a different Worker (`happyhome`). Deploying only ever updates the Worker named in `wrangler.jsonc`, so never rename this one to `happyhome`.

You need Node 22 and Git on your computer. Run these from the project folder after `npm install`.

1. Log in to Cloudflare: `npx wrangler login`
2. Create the database: `npx wrangler d1 create happyhome-field`, then put the printed `database_id` into `wrangler.jsonc` and commit it.
3. Create the photo bucket: `npx wrangler r2 bucket create happyhome-field-photos` (Cloudflare may ask you to enable R2 first).
4. Deploy: `npm run deploy`. It builds the app, applies the database migrations to the live database, and deploys. It prints the address, like `https://happyhome-field.<your-subdomain>.workers.dev`.
5. Set the secrets (each command asks you to paste the value):
   - `npx wrangler secret put SETUP_TOKEN` (any long random string; used once, in step 6)
   - `npx wrangler secret put RESEND_API_KEY`
   - `npx wrangler secret put MAIL_FROM` (e.g. `Happy Home <noreply@send.yourdomain.co.za>`)

   The email account and DNS records are in `docs/research/email-provider.md`. Sign-in codes can't be emailed until that is done.
6. Create the owner account, using the live address and your `SETUP_TOKEN`:

   ```bash
   curl -X POST https://happyhome-field.<your-subdomain>.workers.dev/api/setup -H 'x-setup-token: <your SETUP_TOKEN>' -H 'content-type: application/json' -d '{"name":"Your name","email":"you@example.com"}'
   ```

   After this, setup refuses to run again.
7. Open the address on a phone, sign in, then add Technicians under Users. On Android, use the browser menu: "Add to Home screen".

After that, `npm run deploy` is all that is needed for updates.
