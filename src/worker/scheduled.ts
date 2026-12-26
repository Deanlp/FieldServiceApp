import type { Deps } from "./app";
import { backupIsOpen, continueBackup } from "./bigin-backup";
import { continueCopy, forgetOldCheck } from "./bigin-copy";
import { allBusinesses, hasOutsideAccounts, type BusinessDb } from "./business";
import type { Env } from "./env";
import { retryDuePushes } from "./contact-sync";
import { refreshItemList } from "./ledger";
import { cleanUpStep, monthlyList } from "./old-records";
import { runReaderTrial } from "./reader-trial";
import { deleteOldSignIns } from "./sign-in-limit";
import { retryDueKm } from "./travel";

/** Cron schedules, as set in wrangler.jsonc. */
export const EVERY_15_MINUTES = "*/15 * * * *";
export const NIGHTLY = "0 1 * * *"; // 03:00 in Cape Town

/** Each of the two may take all that one run has, so while a backup is being made they take turns. */
const backupsTurn = async (db: BusinessDb, { features }: Deps, now: number) =>
  features.biginBackup && (!features.biginCopy || Math.floor(now / (15 * 60_000)) % 2 === 0) && (await backupIsOpen(db));

/**
 * Background work run on a schedule. Nightly: delete old sign-ins. After a new
 * trial or model: try the AI service on the made-up messages. While their parts are switched on:
 * make the monthly list of old records and delete what the owner approved, copy from Bigin, retry failed Contact pushes and travel km lookups, and refresh the item list nightly.
 */
export async function runScheduled(cron: string, env: Env, deps: Deps) {
  const { features, clock } = deps;
  const now = clock.now();
  if (cron === NIGHTLY) await deleteOldSignIns(env.DB, now);
  if (cron === EVERY_15_MINUTES && deps.readerTrial) await runReaderTrial(env.DB, deps.readerTrial, () => clock.now());
  for (const db of await allBusinesses(env.DB)) {
    if (features.contactPush && hasOutsideAccounts(db)) await retryDuePushes(db, deps, now);
    if (features.biginCopy && hasOutsideAccounts(db)) {
      if (cron === NIGHTLY) await forgetOldCheck(db, now);
      else if (!(await backupsTurn(db, deps, now))) await continueCopy(db, deps.crm, clock);
    }
    if (features.biginBackup && hasOutsideAccounts(db) && cron === EVERY_15_MINUTES && (await backupsTurn(db, deps, now))) await continueBackup(db, deps.biginArchive, env.PHOTOS, clock);
    if (features.oldRecords) await (cron === NIGHTLY ? monthlyList(db, now) : cleanUpStep(db, env.PHOTOS, clock));
    if (features.travelKm) await retryDueKm(db, deps.distance, now);
    if (features.itemSearch && hasOutsideAccounts(db) && cron === NIGHTLY) await refreshItemList(db, deps.ledger, now);
  }
}
