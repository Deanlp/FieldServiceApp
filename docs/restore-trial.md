# Trying a restore at Cloudflare

How to try once, before real clients go in, that Cloudflare can put a database back to an earlier point (#101). It uses a spare database with made-up names, and never touches the one of the app. For a real restore, see "Putting the database back to an earlier point" in `docs/privacy.md`.

It takes about a quarter of an hour, and costs nothing: Cloudflare doesn't charge for the history or for a restore, and the free plan allows 10 databases. Cloudflare only describes this with commands, so it needs a computer with this project on it (Node 22, `npm install`), and a login for the Cloudflare account that the app runs in.

**Every command below that changes something has `restore-trial` in it. If one says `DB` or `happyhome-field`, stop: that is the live database.**

## The steps

1. **Sign in.** The first command opens the browser. The second shows the account: check that it is the right one.

   ```bash
   npx wrangler login
   npx wrangler whoami
   ```

2. **Make the spare database**, in Western Europe. When it asks to add it to the configuration file, say no.

   ```bash
   npx wrangler d1 create restore-trial --location weur
   ```

3. **Put three made-up people in it**, and see them.

   ```bash
   npx wrangler d1 execute restore-trial --remote --command "CREATE TABLE person (name TEXT); INSERT INTO person VALUES ('Nandi Example'), ('Pieter Example'), ('Zanele Example')"
   npx wrangler d1 execute restore-trial --remote --command "SELECT name FROM person"
   ```

4. **Wait two minutes, write down the time, and wait two more.** This is the moment to go back to.
5. **Break it**, as a mistake would. The last command now shows one person with the wrong name, and the new table.

   ```bash
   npx wrangler d1 execute restore-trial --remote --command "DELETE FROM person WHERE name != 'Nandi Example'; UPDATE person SET name = 'Wrong'; CREATE TABLE mistake (id TEXT)"
   npx wrangler d1 execute restore-trial --remote --command "SELECT name FROM person UNION ALL SELECT name FROM sqlite_master WHERE name = 'mistake'"
   ```

6. **Go back**, with the day and the time that you wrote down. `+02:00` is South African time. Read the question before you say yes: it has to name `restore-trial`. **Write down the bookmark that it prints at the end.**

   ```bash
   npx wrangler d1 time-travel restore restore-trial --timestamp "2027-01-15T09:30:00+02:00"
   ```

7. **Look.** All three people have to be back with their own names, and `mistake` has to be gone.

   ```bash
   npx wrangler d1 execute restore-trial --remote --command "SELECT name FROM person UNION ALL SELECT name FROM sqlite_master WHERE name = 'mistake'"
   ```

8. **Undo the restore**, with the bookmark from step 6, and look again with the command of step 7. The mistake has to be back. This is the way out when somebody goes back to the wrong moment.

   ```bash
   npx wrangler d1 time-travel restore restore-trial --bookmark "<the bookmark>"
   ```

9. **Delete the spare database.** Read the question first here too.

   ```bash
   npx wrangler d1 delete restore-trial
   ```

10. **Write down the result** in the table below, or tell whoever keeps this project.

## What it shows, and what it doesn't

It shows that Cloudflare keeps the history in this account, that whoever tries it has the access they need, and what the questions look like, before it is urgent.

It doesn't show how long it takes with a full database. And it says nothing about photos: they are in another storage, and a deleted photo doesn't come back. It also doesn't show which plan the account is on, which decides how far back you can go: 30 days on the Workers Paid plan and 7 on the free one. The Cloudflare dashboard shows the plan.

## Results

| Date | Who | Did the three people come back? | Did the undo work? |
|---|---|---|---|
| Not done yet | | | |

The commands of steps 3, 5 and 7 were tried on 26 December 2026 on a development computer, against a local database. The rest only works at Cloudflare.

Read on 26 December 2026: [Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/), [the limits of D1](https://developers.cloudflare.com/d1/platform/limits/).
