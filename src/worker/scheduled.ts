import type { Deps } from "./app";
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
  if (features.contactPush) await retryDuePushes(env.DB, deps, now);
  if (features.travelKm) await retryDueKm(env.DB, deps.distance, now);
  if (features.itemSearch && cron === NIGHTLY) await refreshItemList(env.DB, deps.ledger, now);
}
