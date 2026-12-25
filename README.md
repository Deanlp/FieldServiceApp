# Happy Appliances field service app

Job-management app for Happy Home Appliance Repairs (Pty) Ltd. See `GLOSSARY.md` for the domain language, `docs/adr/` for architecture decisions, the plan in GitHub issue #29, and `docs/design/screens/` for the agreed screens (open `index.html` in a browser; everything in them is made up).

It is a TypeScript web app, installable to a phone's home screen, running on Cloudflare: Workers (API), D1 (database) and R2 (photos). See ADR 0004.

## Layout

- `src/worker/`: the API (Hono on a Cloudflare Worker). `app.ts` builds the API from a set of adapters; `index.ts` is the deployed entry point.
- `src/worker/adapters/`: interfaces for outside systems (Zoho Books, Bigin, email, maps). Production uses real adapters as each integration ticket lands.
- `src/web/`: the installable web app (React, built by Vite into `dist/`, served by the Worker).
- `migrations/`: D1 database migrations, applied in order.
- `test/server/`: **Seam 1** tests. Real requests against the API, running in the Workers runtime with a real local D1 database. Outside systems are recording fakes (`test/support/fakes.ts`).
- `test/modules/`: **Seam 2** tests. Pure domain modules such as the Warranty Claim builder, run in plain Node.

## Parts that are switched off

These parts are built but left out of the agreed first version. They are switched off in one place, `src/domain/features.ts`:

| Switch | What it hides |
|---|---|
| `liveMap` | The Live map, and asking a phone for its location |
| `warranty` | The Warranty screen and the warranty section on a job |
| `travelKm` | Travel km on visits and jobs, and the base address in Settings |
| `stats` | The Stats screen and its downloads |
| `itemSearch` | Searching the Zoho Books item list for parts, and the nightly copy of that list |
| `contactPush` | Sending contacts to Bigin and Zoho Books |

While a part is off, its screens don't show, its API routes answer 404 and its background work doesn't run. Its tables and its tests stay. To bring one back, set its switch to `true`, change the first test in `test/server/hidden-parts.test.ts` to match, and deploy. A test of a part that is off switches it on for itself: `harness({ stats: true })`.

## Run locally

```bash
npm install
cp .dev.vars.example .dev.vars
npm run dev
```

This builds the web app, applies migrations to a local database, and serves everything at http://localhost:8787. With `.dev.vars` copied, emails (including sign-in codes) are printed in the terminal instead of being sent.

Make the first (owner) login once, at http://localhost:8787/setup. The setup key is the `SETUP_TOKEN` in `.dev.vars`.

## Test

```bash
npm run typecheck
npm test
npm run test:browser
```

`npm run test:browser` builds the app and opens every screen by its address in Chrome, on a phone's and a computer's width, in light and dark. It fails on sideways scrolling, faint text, buttons that are too small to tap, and anything that loads from another website. A new screen goes in the list in `test/browser/screens.test.ts`. It uses the Chrome on your computer, or the one at `CHROME_PATH`. Add `SHOTS=some-folder` to keep a picture of each screen.

CI runs the typecheck, both kinds of test and the build on every push.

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
8. **Settings → Variables and secrets** on the Worker: add these as **Secret** (not plain text) so they survive deploys: `SETUP_TOKEN` (a random string of at least 20 characters), `RESEND_API_KEY`, `MAIL_FROM` (e.g. `Happy Appliances <noreply@send.yourdomain.co.za>`). Email set-up is in `docs/research/email-provider.md`.

The Node version is pinned to 22 by `.node-version`.

### Option B: deploy from your computer

You need Node 22 and Git. After `npm install`:

1. `npx wrangler login`
2. `npx wrangler d1 create happyhome-field`, then put the printed `database_id` into `wrangler.jsonc` and commit it (already done for the live database).
3. `npx wrangler r2 bucket create happyhome-field-photos`
4. `npm run deploy`
5. `npx wrangler secret put SETUP_TOKEN`, then `RESEND_API_KEY`, then `MAIL_FROM`.

### Connect Zoho Books (not needed now)

Only for `itemSearch` and `contactPush`, which are switched off. #56 connects the app to Zoho Books again, and then only to read, so it needs a smaller scope than the one below.

With those parts switched on, until this is done the app works, but Contacts can't be sent to Zoho Books and the parts list stays empty (Technicians can still type parts in). Background: `docs/research/zoho-books-api.md`.

1. **Find your data centre.** Sign in to Zoho Books and look at the address bar: `books.zoho.com` means accounts server `https://accounts.zoho.com`; `books.zoho.eu` means `https://accounts.zoho.eu`. Also note the **Organization ID** (Settings → Organization Profile, or Manage Organizations).
2. **Create a Self Client.** Go to the API console on the same data centre (`api-console.zoho.com` or `api-console.zoho.eu`), choose **Self Client**, and copy the **Client ID** and **Client Secret**.
3. **Generate a code.** In the Self Client's **Generate Code** tab, paste this scope (it leaves out delete on purpose), set the time to 10 minutes, and choose your Books organisation:

   ```
   ZohoBooks.contacts.CREATE,ZohoBooks.contacts.READ,ZohoBooks.contacts.UPDATE,ZohoBooks.estimates.CREATE,ZohoBooks.estimates.READ,ZohoBooks.estimates.UPDATE,ZohoBooks.invoices.CREATE,ZohoBooks.invoices.READ,ZohoBooks.invoices.UPDATE,ZohoBooks.settings.READ
   ```

4. **Swap the code for a refresh token** within those 10 minutes, on your computer (use your accounts server if it isn't `.com`):

   ```bash
   curl -X POST https://accounts.zoho.com/oauth/v2/token -d grant_type=authorization_code -d client_id=<Client ID> -d client_secret=<Client Secret> -d code=<the code>
   ```

   Copy `refresh_token` from the reply. It doesn't expire, so treat it like a password.
5. **Add the Worker secrets.** On the Worker, **Settings → Variables and secrets**, add as **Secret**: `ZOHO_CLIENT_ID`, `ZOHO_CLIENT_SECRET`, `ZOHO_REFRESH_TOKEN`, `ZOHO_ORGANIZATION_ID`. If your accounts server isn't `https://accounts.zoho.com`, also add `ZOHO_ACCOUNTS_URL` (e.g. `https://accounts.zoho.eu`).
6. **Check it works** (do this once, and note the date in issue #21):
   - In the app, **Parts → Update now**. The item count should match the active items in Zoho Books, with no error.
   - Create a test Contact with your own phone number, open it, and tap **Send to Zoho Books now**. It should show "Up to date", and the contact should appear in Zoho Books as a customer, with the phone and email on its primary contact person.
   - Edit the test Contact's name in the app. The change should show in Zoho Books within a few seconds, without a second contact appearing.
   - Then delete the test contact in Zoho Books by hand (the app has no permission to delete).

**How it behaves.** A Contact goes to Zoho Books only when a Quote or invoice needs it, or when the Office taps **Send to Zoho Books now** (ADR 0005). The first time, the app links to an existing Zoho contact with the same phone number or email instead of creating a duplicate. After that, every edit in the app is pushed to Zoho straight after saving, overwriting changes made there. A failed push is shown on the Contact and retried automatically (after 5 min, 15 min, 1 h, 3 h, 12 h and 24 h); if Zoho rejected the details, it waits for the Office to tap **Retry now**. The parts list is copied from Zoho Books every night at 03:00 and on **Update now**. Its prices are never shown to Technicians.

### Connect Bigin (not needed now)

Only for `contactPush`, which is switched off (ADR 0006). #38 connects the app to Bigin to read from it, with a scope of its own. Don't use the steps below for that.

Every new or edited Contact is pushed one way to Bigin, as ADR 0005 first had it. Until this is done, each Contact shows "Bigin is not connected yet". Background: `docs/research/bigin-api.md`.

1. **Turn off Zoho's own Bigin ↔ Books contact sync**, if it is on (in Bigin's settings, under the Zoho Books integration). Pausing or disabling its Contacts and Companies sync leaves existing Books records alone. Otherwise Bigin edits and deletions flow into the ledger behind the app's back.
2. **Add the matching field in Bigin.** In Bigin's settings, where modules and fields are customised, add a single-line field named exactly **App Contact ID** to **Contacts** and to **Companies**, and tick **Do not allow duplicate values** on both. Check its API name is `App_Contact_ID` (it is shown when you edit the field).
3. **Generate a code** in the same Self Client you made for Zoho Books (Generate Code tab, 10 minutes, choose your **Bigin** organisation), with this scope:

   ```
   ZohoBigin.modules.contacts.ALL,ZohoBigin.modules.accounts.ALL,ZohoSearch.securesearch.READ,ZohoBigin.settings.fields.READ
   ```

4. **Swap it for a refresh token** with the same `curl` as for Zoho Books, step 4, and copy `refresh_token`.
5. **Add the Worker secret** `BIGIN_REFRESH_TOKEN`. It uses the Zoho Books client id and secret and accounts server; only if you made a separate Self Client for Bigin, also add `BIGIN_CLIENT_ID` and `BIGIN_CLIENT_SECRET`.
6. **Check it works** (once, and note the date in issue #25):
   - Create a test Contact with your own phone number. Within a few seconds its Contact screen should show Bigin "Up to date", and it should appear in Bigin under Contacts with the name, mobile, email and suburb (no street address).
   - Edit its name in the app. Bigin should show the change, with no second record.
   - Create a test organisation Contact. It should appear under Companies.
   - Delete both test records in Bigin by hand.

**How it behaves.** The push runs straight after saving, so saving never waits for Bigin. The first time, the app links to an existing Bigin record with the same phone number (or, for a person, email) instead of creating a duplicate; after that it updates that record, overwriting edits made in Bigin. Nothing is read back. Only name, phone numbers, email and suburb are sent. Failures show on the Contact and are retried like Zoho Books pushes. Contacts saved before Bigin was connected are not sent until they are next edited or the Office taps **Retry now**; the launch import (issue #27) sends the rest.

### Connect Geoapify (not needed now)

Only for `travelKm`, which is switched off.

Each Visit's travel km (the driving round trip from the base address to the service address and back) is worked out by Geoapify and stored on the Visit for the SMEG Warranty Claim. Until this is done, Visits show "km missing" and the Office or Technician types the km in. Background and why Geoapify: `docs/research/maps-distance-provider.md`.

1. **Ask Geoapify for their Data Processing Agreement** and sign it (POPIA: Customer addresses are sent to Geoapify, which hosts in the EU). Their privacy policy says a DPA is available on request.
2. **Create a free account and an API key** at geoapify.com (the free plan allows commercial use; our volume is well under its daily credits). Keep this key server-side only; don't reuse it in the browser.
3. **Add the Worker secret** `GEOAPIFY_API_KEY`.
4. **Set the base address** in the app: Office → **Settings**. Visits still missing km are worked out straight away.
5. **Check it works** (once, and note the date in issue #16): book a Visit for a Job with a known address. Within a few seconds the Visit should show "Travel: N km round trip (… out, … back)". Compare it with a maps app; one-way streets mean the two legs can differ.

**How it behaves.** Km is worked out after a Visit is booked and again when the Job's service address changes, so saving never waits for the maps service. Each figure keeps its two legs and how it was worked out ("Geoapify drive (balanced); address matched to building"). A temporary failure is retried by the 15-minute schedule; an address Geoapify can't find is not, and shows why. Km someone typed in (the Office under the Visit, or the Technician at close-out) is never replaced automatically, and is recorded with who entered it. Once a Job is Claimed, its km stay as they are. Changing the base address only affects Visits that have no km yet.

### Make the first login (once, either way)

1. Check on the Worker's page, under **Settings → Variables and secrets**, that `SETUP_TOKEN`, `RESEND_API_KEY` and `MAIL_FROM` are there.
2. Open `/setup` on your live address (shown on the Worker's page).
3. Enter the setup key, your name and your email. The app emails you a 6-digit code.
4. Enter the code. You're the owner now, and you add everyone else under **Users**.

To try it before your own domain is set up in Resend, use `Happy Appliances <onboarding@resend.dev>` as `MAIL_FROM`. Resend then only mails the address of your own Resend account, so use that address for the first login.

If the code doesn't arrive, or the email address was wrong, open `/setup` again and correct it. That works until somebody has signed in, and never after that. On Android, use the browser menu: "Add to Home screen".
