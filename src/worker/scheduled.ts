import type { Deps } from "./app";
import type { Env } from "./env";
import { refreshItemList, retryDueLedgerPushes } from "./ledger";

/** Cron schedules, as set in wrangler.jsonc. */
export const EVERY_15_MINUTES = "*/15 * * * *";
export const NIGHTLY = "0 1 * * *"; // 03:00 in Cape Town

/** Background work run on a schedule: retry failed Zoho Books pushes; refresh the item list nightly. */
export async function runScheduled(cron: string, env: Env, deps: Deps) {
  const now = deps.clock.now();
  await retryDueLedgerPushes(env.DB, deps.ledger, now);
  if (cron === NIGHTLY) await refreshItemList(env.DB, deps.ledger, now);
}
