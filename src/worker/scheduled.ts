import type { Deps } from "./app";
import { allBusinesses, hasOutsideAccounts } from "./business";
import type { Env } from "./env";
import { retryDuePushes } from "./contact-sync";
import { refreshItemList } from "./ledger";
import { deleteOldSignIns } from "./sign-in-limit";
import { retryDueKm } from "./travel";

/** Cron schedules, as set in wrangler.jsonc. */
export const EVERY_15_MINUTES = "*/15 * * * *";
export const NIGHTLY = "0 1 * * *"; // 03:00 in Cape Town

/**
 * Background work run on a schedule. Nightly: delete old sign-ins. While their parts are switched on:
 * retry failed Contact pushes (Zoho Books, Bigin) and travel km lookups, and refresh the item list nightly.
 */
export async function runScheduled(cron: string, env: Env, deps: Deps) {
  const { features, clock } = deps;
  const now = clock.now();
  if (cron === NIGHTLY) await deleteOldSignIns(env.DB, now);
  for (const db of await allBusinesses(env.DB)) {
    if (features.contactPush && hasOutsideAccounts(db)) await retryDuePushes(db, deps, now);
    if (features.travelKm) await retryDueKm(db, deps.distance, now);
    if (features.itemSearch && hasOutsideAccounts(db) && cron === NIGHTLY) await refreshItemList(db, deps.ledger, now);
  }
}
