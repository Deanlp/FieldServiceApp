import type { Deps } from "./app";
import type { Env } from "./env";
import { retryDuePushes } from "./contact-sync";
import { refreshItemList } from "./ledger";
import { deleteOldSignIns } from "./sign-in-limit";
import { retryDueKm } from "./travel";

/** Cron schedules, as set in wrangler.jsonc. */
export const EVERY_15_MINUTES = "*/15 * * * *";
export const NIGHTLY = "0 1 * * *"; // 03:00 in Cape Town

/** Background work run on a schedule: retry failed Contact pushes (Zoho Books, Bigin) and travel km lookups; nightly, delete old sign-ins and refresh the item list. */
export async function runScheduled(cron: string, env: Env, deps: Deps) {
  const now = deps.clock.now();
  if (cron === NIGHTLY) await deleteOldSignIns(env.DB, now);
  await retryDuePushes(env.DB, deps, now);
  await retryDueKm(env.DB, deps.distance, now);
  if (cron === NIGHTLY) await refreshItemList(env.DB, deps.ledger, now);
}
