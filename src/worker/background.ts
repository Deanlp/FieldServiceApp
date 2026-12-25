import type { Context } from "hono";
import type { AppContext } from "./app";
import { logProblem } from "./log";

/** Background work shared by Contact pushes and travel km: retry timing, and running after the response. */

const MINUTE = 60_000;
/** Wait before automatic retry n (after n failures). After the last one, only a person retrying tries again. */
export const BACKOFF = [5, 15, 60, 180, 720, 1440].map((m) => m * MINUTE);

/** When to try again after `attempts` failures, or null for "don't, until someone asks". */
export function nextAttemptAt(attempts: number, retryable: boolean, now: number): number | null {
  return retryable && attempts <= BACKOFF.length ? now + BACKOFF[attempts - 1]! : null;
}

/**
 * Runs `work` after the response has been sent, so the person isn't kept waiting
 * on an outside system. Without an execution context (tests), runs it straight away.
 * Work cut short is picked up by the scheduled retry.
 */
export async function afterResponse(c: Context<AppContext>, work: () => Promise<unknown>) {
  let ctx: { waitUntil(p: Promise<unknown>): void } | undefined;
  try {
    ctx = c.executionCtx;
  } catch {
    ctx = undefined;
  }
  if (ctx) ctx.waitUntil(work().catch((e) => logProblem("Background work failed", e)));
  else await work();
}
