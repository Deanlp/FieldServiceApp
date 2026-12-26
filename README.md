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
| `warranty` | The Warranty screen and the warranty section on a job |
| `travelKm` | Travel km on visits and jobs, and the base address in Settings |
| `stats` | The Stats screen and its downloads |
| `itemSearch` | Searching the Zoho Books item list for parts, and the nightly copy of that list |
| `contactPush` | Sending contacts to Zoho Books |
| `booksLinks` | Reading the numbers of quotes, invoices and purchase orders from Zoho Books onto their jobs (ADR 0028) |
| `biginCopy` | Copying contacts, companies, jobs and visits from Bigin, and the owner's screen for it |
| `biginBackup` | Copying the photos and files in Bigin, a full backup of it, and the owner's screen for both |
| `biginSwitch` | The screens for the day of the switch from Bigin: what still has to be ready, going through the open jobs, the switch itself, and the way back |
| `oldRecords` | Deleting old photos, jobs and contacts, and everything about one person, with the owner's screens for both (ADR 0031) |
| `jobReader` | The box on New job that fills in the form from a pasted message |

While a part is off, its screens don't show, its API routes answer 404 and its background work doesn't run. Its tables and its tests stay. To bring one back, set its switch to `true`, change the first test in `test/server/hidden-parts.test.ts` to match, and deploy. A test of a part that is off switches it on for itself: `harness({ stats: true })`.

## Run locally

```bash
npm install
cp .dev.vars.example .dev.vars
npm run dev
```

This builds the web app, applies migrations to a local database, and serves everything at http://localhost:8787. With `.dev.vars` copied, emails (including sign-in codes) are printed in the terminal instead of being sent.

Make the first (owner) login once, at http://localhost:8787/setup. The setup key is the `SETUP_TOKEN` in `.dev.vars`.

## Privacy

`docs/privacy.md` says what is stored, where, who can see it, and how to put the database back to an earlier point. `docs/restore-trial.md` has the steps to try that once, without touching the live database.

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

### Connect Zoho Books to read it (not yet)

For `booksLinks`, which puts the numbers of quotes, invoices and purchase orders on their jobs (ADR 0028). **Only after the jobs are copied from Bigin and the owner has said yes.** The app only reads Zoho Books.

1. **Follow steps 1 to 5 below**, under "Connect Zoho Books to write to it", with exactly this scope in step 3. It can read these three lists and nothing else:

   ```
   ZohoBooks.estimates.READ,ZohoBooks.invoices.READ,ZohoBooks.purchaseorders.READ
   ```

2. **Switch `booksLinks` on** in `src/domain/features.ts`, change the first test in `test/server/hidden-parts.test.ts` to match, and deploy.
3. **Do a trial.** As the owner, open **Menu → Numbers from Zoho Books → Do a trial**. It saves nothing. Compare the counts with Zoho Books, and look through what is left out. If it says that Zoho Books didn't tell whether some are linked to Bigin, stop there: the app has to ask for those another way first.
4. **Put the numbers on the jobs** once the trial looks right. Then download the full list, and compare a few jobs with Zoho Books.

It can be done again until the switch. Correct a document that was left out in Zoho Books, by hand, and the next run finds it.

**The rule from now on: every quote, invoice and purchase order names its job.** Put the job's number, such as AR501, in the **Reference** of every new quote and invoice, and in the reference or the job field of every purchase order. One number each. That works with or without a link to Bigin.

### Connect Zoho Books to write to it (not needed now)

Only for `itemSearch` and `contactPush`, which are switched off. Never use this scope for `booksLinks`.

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

### Connect Bigin (not yet)

For `biginCopy`, which copies contacts, companies, jobs and visits from Bigin until the switch (ADR 0015 and 0016). **Only after the privacy check (#44) is done and the owner has said yes**, because from then on the app holds real people's details. The app only reads Bigin.

1. **Create a Self Client** in Zoho's API console, on the same data centre as your Bigin: `api-console.zoho.com` when Bigin opens at `bigin.zoho.com`, `api-console.zoho.eu` when it opens at `bigin.zoho.eu`. Copy the **Client ID** and **Client Secret**.
2. **Generate a code** in its **Generate Code** tab, with exactly this scope, which can read and nothing else. Set the time to 10 minutes and choose your **Bigin** organisation.

   ```
   ZohoBigin.modules.contacts.READ,ZohoBigin.modules.accounts.READ,ZohoBigin.modules.pipelines.READ,ZohoBigin.modules.events.READ
   ```

3. **Swap the code for a refresh token** within those 10 minutes, on your computer (use your own accounts server if it isn't `.com`):

   ```bash
   curl -X POST https://accounts.zoho.com/oauth/v2/token -d grant_type=authorization_code -d client_id=<Client ID> -d client_secret=<Client Secret> -d code=<the code>
   ```

   Copy `refresh_token` from the reply. It doesn't expire, so treat it like a password.
4. **Add the Worker secrets** `BIGIN_CLIENT_ID`, `BIGIN_CLIENT_SECRET` and `BIGIN_REFRESH_TOKEN`. If your accounts server isn't `https://accounts.zoho.com`, also add `ZOHO_ACCOUNTS_URL`.
5. **Switch `biginCopy` on** in `src/domain/features.ts`, change the first test in `test/server/hidden-parts.test.ts` to match, and deploy.
6. **Clear the test records** that were made while trying the app out: **Settings → Clear the test records**. It works once, and not any more once the copy has started (ADR 0032).
7. **Check first.** As the owner, open **Menu → Copy from Bigin → Check first**. It adds nothing. Compare the counts with Bigin's, and look through the lists: jobs without a number, stages and partners that the app doesn't know, and technicians without a login. Add the partners and the logins first, then check again.
8. **Start the copy** once the check looks right. Compare a few contacts and jobs with Bigin, change one in Bigin, and see it change here within 30 minutes.

**How it behaves.** An error shows on that screen and the copy tries again at the next quarter of an hour, from the same page. **Read everything again** also picks up records that were left out and have been cleared up since. **Stop the copy** keeps what is here. **Work on this job here**, on a job, ends the copy for that one job.

### Bring the photos across, and save a full backup of Bigin (not yet)

For `biginBackup` (ADR 0029). **Copying anything needs the owner's own yes, after they have seen the size and the cost.** Do it once the copy above has finished, and again just before Bigin is ended.

1. **Make a new key** in the same way as above, with this scope instead. It can read more, and nothing else. Put the new `refresh_token` in `BIGIN_REFRESH_TOKEN`, in place of the first one.

   ```
   ZohoBigin.modules.contacts.READ,ZohoBigin.modules.accounts.READ,ZohoBigin.modules.pipelines.READ,ZohoBigin.modules.events.READ,ZohoBigin.modules.tasks.READ,ZohoBigin.modules.calls.READ,ZohoBigin.modules.products.READ,ZohoBigin.modules.notes.READ,ZohoBigin.modules.attachments.READ,ZohoBigin.coql.READ,ZohoBigin.bulk.READ
   ```

2. **Switch `biginBackup` on** in `src/domain/features.ts`, change the first test in `test/server/hidden-parts.test.ts` to match, and deploy.
3. **Count the files.** As the owner, open **Menu → Photos and backup of Bigin → Count the files**. It copies nothing. It shows how many files there are, their size, and what they cost to keep. The first 10 GB in Cloudflare R2 are free, and after that a GB costs $0.015 a month, or $0.0185 from 15 March 2027 ([prices](https://developers.cloudflare.com/r2/pricing/), read on 26 December 2026).
4. **Copy**, once the owner agrees with that. It goes fastest with the screen open. With the screen closed the schedule does about 80 files an hour. On the free Workers plan, tap **Stop for now** after about 8 000 files in a day: that plan allows 100 000 changed rows in the database a day, and after that nobody can save anything until the next day.
5. **Look at what failed**, at the bottom of the screen, and open those files in Bigin. **Try the failed files again** once they are put right.
6. **Check it.** Each list should have the number that Bigin gives. Take 20 records at random from the lists and compare them with Bigin, and open the photos of a few old jobs. Keep a note of it in issue #57.
7. **Keep a copy of your own**, away from Cloudflare. The lists download from the screen. All files together are in the bucket under `bigin/`, and a tool such as [rclone](https://developers.cloudflare.com/r2/examples/rclone/) downloads them. `Files.csv` says which file belongs to which record. It holds client details, so keep it somewhere safe.

**What isn't in it**, because Bigin doesn't give it this way: emails and messages, the history of stages, recordings of calls, and Bigin's own settings. A file that is deleted in Bigin after it was copied stays here.

### Switch from Bigin to the app (not yet)

For `biginSwitch` (ADR 0030). **The owner picks the day and presses the button. Nobody else does, and no agent.** What has to be done before, on the day and after it is in [`docs/switch-day.md`](docs/switch-day.md). It needs `biginCopy` to be on. To see the screens, switch `biginSwitch` on in `src/domain/features.ts`, change the first test in `test/server/hidden-parts.test.ts` to match, and deploy.

### Delete old records on time (not yet)

For `oldRecords` (ADR 0031). **Only after the owner has said how long to keep jobs, photos and the backup of Bigin.** Deleting can't be undone.

1. **Switch `oldRecords` on** in `src/domain/features.ts`, change the first test in `test/server/hidden-parts.test.ts` to match, and deploy. Nothing is deleted by that.
2. **Set the periods.** As the owner, open **Menu → Old records**, fill in the years and save.
3. **Look at the list** every month. The owner gets a to-do when there is something on it. Leave out what is still needed, and approve the rest. Before the first time, take a random ten from the list and check that they are as old as it says.
4. **When somebody asks for their details**, or wants them deleted: **People → the person → Everything about this person**.

### The AI service that reads messages (switched off)

For `jobReader`, which fills in a new job from a pasted email, WhatsApp or phone note (ADR 0023). It uses Cloudflare Workers AI, in the same Cloudflare account as the app, so there is no key to set. **Switch it on only after the owner has seen how well it reads and has said yes**, because from then on client details go there.

- **The model** is `JOB_READER_MODEL` in `wrangler.jsonc`: one of the models in `src/worker/adapters/workers-ai.ts`.
- **What it costs.** Cloudflare gives 10 000 neurons a day for free. On the free Workers plan it stops there, and on the paid plan each 1 000 more cost $0.011 ([prices](https://developers.cloudflare.com/workers-ai/platform/pricing/), read on 26 December 2026). The app reads at most 60 messages a day.
- **How well it reads.** It only exists at Cloudflare, so no test can use it. Within 15 minutes after a deploy, the live app asks the model in `JOB_READER_MODEL` for each made-up message in `src/domain/sample-messages.ts` once, and keeps the answers in the table `reader_trial`. After a change to the question, a message or a model, make `TRIAL` in `src/worker/reader-trial.ts` one higher to ask everything again. This works while the part is off, and uses nothing of the business.

To see the answers:

```bash
npx wrangler d1 execute DB --remote --command "SELECT model, message, answer, problem, tokens_in, tokens_out, took_ms FROM reader_trial WHERE trial = (SELECT MAX(trial) FROM reader_trial) ORDER BY model, message"
```

### Connect Geoapify (not needed now)

Only for `travelKm`, which is switched off.

Each Visit's travel km (the driving round trip from the base address to the service address and back) is worked out by Geoapify and stored on the Visit for the SMEG Warranty Claim. Until this is done, Visits show "km missing" and the Office or Technician types the km in. Background and why Geoapify: `docs/research/maps-distance-provider.md`.

1. **Ask Geoapify for their Data Processing Agreement** and sign it (POPIA: Customer addresses are sent to Geoapify, which hosts in the EU). Their privacy policy says a DPA is available on request.
2. **Create a free account and an API key** at geoapify.com (the free plan allows commercial use; our volume is well under its daily credits). Keep this key server-side only; don't reuse it in the browser.
3. **Add the Worker secret** `GEOAPIFY_API_KEY`.
4. **Set the base address** in the app: Office → **Settings**. Visits still missing km are worked out straight away.
5. **Check it works** (once, and note the date in issue #16): book a Visit for a Job with a known address. Within a few seconds the Visit should show "Travel: N km round trip (… out, … back)". Compare it with a maps app; one-way streets mean the two legs can differ.

**How it behaves.** Km is worked out after a Visit is booked and again when the Job's service address changes, so saving never waits for the maps service. Each figure keeps its two legs and how it was worked out ("Geoapify drive (balanced); address matched to building"). A temporary failure is retried by the 15-minute schedule; an address Geoapify can't find is not, and shows why. Km someone typed in (the Office under the Visit, or the Technician with their report, which the form no longer asks) is never replaced automatically, and is recorded with who entered it. Once a Job is Claimed, its km stay as they are. Changing the base address only affects Visits that have no km yet.

### Make the first login (once, either way)

1. Check on the Worker's page, under **Settings → Variables and secrets**, that `SETUP_TOKEN`, `RESEND_API_KEY` and `MAIL_FROM` are there.
2. Open `/setup` on your live address (shown on the Worker's page).
3. Enter the setup key, your name and your email. The app emails you a 6-digit code.
4. Enter the code. You're the owner now, and you add everyone else under **Users**.

To try it before your own domain is set up in Resend, use `Happy Appliances <onboarding@resend.dev>` as `MAIL_FROM`. Resend then only mails the address of your own Resend account, so use that address for the first login.

If the code doesn't arrive, or the email address was wrong, open `/setup` again and correct it. That works until somebody has signed in, and never after that. On Android, use the browser menu: "Add to Home screen".
