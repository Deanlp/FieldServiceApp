import { Hono } from "hono";
import { OutsideSystemError, type Distance } from "./adapters";
import type { AppContext } from "./app";
import { requireRole } from "./auth";
import { afterResponse, nextAttemptAt } from "./background";
import type { BusinessDb } from "./business";

/**
 * Travel km per Visit (ticket 11, #16): the driving round trip from the base address to the
 * Job's service address and back, worked out by the maps service and stored on the Visit.
 * The Office can type a figure in by hand, and the Technician can correct it at close-out.
 */

export const BASE_ADDRESS_KEY = "base_address";
export const MAX_KM = 2000;
/** Once a Job has been claimed (or is finished), its km are evidence: nothing recalculates them automatically. */
const FROZEN_JOB_STATUSES = ["Claimed", "Closed", "Cancelled"];
const FROZEN = FROZEN_JOB_STATUSES.map((s) => `'${s}'`).join(", ");
export const isFrozen = (jobStatus: string) => FROZEN_JOB_STATUSES.includes(jobStatus);

export type KmSource = "calculated" | "office" | "technician";

export interface VisitTravel {
  roundTripKm: number | null;
  outboundKm: number | null;
  returnKm: number | null;
  /** null while km is missing. */
  source: KmSource | null;
  setBy: string | null;
  setAt: number | null;
  method: string | null;
  /** Why the last lookup failed, while km is missing. */
  error: string | null;
  /** A lookup is queued (straight away, or a retry after a failure). */
  pending: boolean;
}

export type TravelRow = {
  outbound_km: number | null; return_km: number | null; round_trip_km: number | null; km_source: KmSource | null;
  km_set_by_name: string | null; km_set_at: number | null; km_method: string | null; km_error: string | null; km_next_attempt_at: number | null;
};
/** Join to add to a visit query (aliased `v`) so `toTravel` has the name of whoever set the km. */
export const KM_SET_BY_JOIN = "LEFT JOIN app_user ku ON ku.id = v.km_set_by";
export const KM_SET_BY_NAME = "ku.name AS km_set_by_name";

export const toTravel = (r: TravelRow): VisitTravel => ({
  roundTripKm: r.round_trip_km,
  outboundKm: r.outbound_km,
  returnKm: r.return_km,
  source: r.km_source,
  setBy: r.km_set_by_name,
  setAt: r.km_set_at,
  method: r.km_method,
  error: r.km_error,
  pending: r.km_source === null && r.km_next_attempt_at !== null,
});

/** The address text sent to the maps service for a Job. */
export const serviceAddressText = (line: string, suburb: string) => joinAddress(line, suburb, "South Africa");
export const joinAddress = (...parts: string[]) => parts.map((p) => p.trim()).filter(Boolean).join(", ");

export async function baseAddress(db: BusinessDb): Promise<string | null> {
  const row = await db.prepare("SELECT value FROM app_setting WHERE key = ? AND business_id = :business").bind(BASE_ADDRESS_KEY).first<{ value: string }>();
  return row?.value ?? null;
}

/** km to 2 decimals (10 m): enough to add up legs without drift; screens and the claim round further. */
const km = (n: number) => Math.round(n * 100) / 100;

/** A km figure typed in by a person: 0 to 2,000, kept to 0.1 km. Undefined/null pass through. */
export function parseKm(v: unknown): number | null | undefined {
  if (v === undefined || v === null) return v;
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > MAX_KM) throw new InvalidKm();
  return Math.round(v * 10) / 10;
}
export class InvalidKm extends Error {
  constructor() {
    super("invalid_km");
  }
}

/**
 * Looks up the round trip for one Visit and stores it. A Visit whose km a person typed in is
 * left alone. On failure the Visit stays "km missing" and is retried later if the failure is temporary.
 */
export async function calculateVisitKm(db: BusinessDb, distance: Distance, visitId: string, now: number) {
  const v = await db
    .prepare(
      `SELECT v.km_source, v.km_attempts, j.service_line, j.service_suburb
       FROM visit v JOIN job j ON j.id = v.job_id WHERE v.id = ? AND v.business_id = :business`,
    )
    .bind(visitId)
    .first<{ km_source: KmSource | null; km_attempts: number; service_line: string; service_suburb: string }>();
  if (!v) return;
  if (v.km_source === "office" || v.km_source === "technician") {
    await db.prepare("UPDATE visit SET km_next_attempt_at = NULL WHERE id = ? AND business_id = :business").bind(visitId).run();
    return;
  }

  const fail = (message: string, retryable: boolean) => {
    const attempts = v.km_attempts + 1;
    return db
      .prepare("UPDATE visit SET km_error = ?, km_attempts = ?, km_next_attempt_at = ? WHERE id = ? AND km_source IS NULL AND business_id = :business")
      .bind(message, attempts, nextAttemptAt(attempts, retryable, now), visitId)
      .run();
  };

  const base = await baseAddress(db);
  if (!base) return fail("Set the base address in Settings first.", false);

  try {
    const trip = await distance.roundTrip(base, serviceAddressText(v.service_line, v.service_suburb));
    const out = km(trip.outboundKm);
    const back = km(trip.returnKm);
    // Guarded: if someone typed a figure in while the lookup ran, theirs wins.
    await db
      .prepare(
        `UPDATE visit SET outbound_km = ?, return_km = ?, round_trip_km = ?, km_source = 'calculated', km_set_by = NULL, km_set_at = ?,
           km_method = ?, km_error = NULL, km_attempts = 0, km_next_attempt_at = NULL
         WHERE id = ? AND (km_source IS NULL OR km_source = 'calculated') AND business_id = :business`,
      )
      .bind(out, back, km(out + back), now, trip.method, visitId)
      .run();
  } catch (e) {
    if (e instanceof OutsideSystemError) return fail(e.message, e.retryable);
    console.error("Travel km lookup failed", e);
    return fail("The maps lookup failed unexpectedly. It will be tried again.", true);
  }
}

/** Marks Visits "km missing" and due for a lookup now. Typed-in figures and frozen Jobs are left alone. */
async function queueLookups(db: BusinessDb, where: string, binds: unknown[], now: number): Promise<string[]> {
  const { results } = await db
    .prepare(
      `UPDATE visit SET outbound_km = NULL, return_km = NULL, round_trip_km = NULL, km_source = NULL, km_set_by = NULL, km_set_at = NULL,
         km_method = NULL, km_error = NULL, km_attempts = 0, km_next_attempt_at = ?
       WHERE business_id = :business AND (km_source IS NULL OR km_source = 'calculated')
         AND job_id NOT IN (SELECT id FROM job WHERE status IN (${FROZEN})) AND ${where}
       RETURNING id`,
    )
    .bind(now, ...binds)
    .all<{ id: string }>();
  return results.map((r) => r.id);
}

/** After a Job's service address changes: recalculate its Visits. */
export const queueJobLookups = (db: BusinessDb, jobId: string, now: number) => queueLookups(db, "job_id = ?", [jobId], now);
/** A newly booked Visit, or one the Office asked to recalculate. */
export const queueVisitLookup = (db: BusinessDb, visitId: string, now: number) => queueLookups(db, "id = ?", [visitId], now);

/** Runs lookups for these Visits after the response is sent (straight away in tests). */
export function calculateAfterResponse(c: import("hono").Context<AppContext>, visitIds: string[]) {
  if (visitIds.length === 0) return Promise.resolve();
  const { distance, clock } = c.var.deps;
  return afterResponse(c, async () => {
    for (const id of visitIds) await calculateVisitKm(c.var.db, distance, id, clock.now());
  });
}

/** Scheduled: lookups that are due (new, or retries after a temporary failure). */
export async function retryDueKm(db: BusinessDb, distance: Distance, now: number) {
  const { results } = await db
    .prepare("SELECT id FROM visit WHERE km_next_attempt_at IS NOT NULL AND km_next_attempt_at <= ? AND business_id = :business ORDER BY km_next_attempt_at LIMIT 50")
    .bind(now)
    .all<{ id: string }>();
  for (const r of results) await calculateVisitKm(db, distance, r.id, now);
}

/** Settings (Office): the base address every trip starts and ends at. */
export function settingsRoutes() {
  const r = new Hono<AppContext>();
  r.use(requireRole("office"));

  const view = async (db: BusinessDb) => {
    const [base, missing] = await Promise.all([
      baseAddress(db),
      db
        .prepare(
          `SELECT COUNT(*) AS n, (SELECT km_error FROM visit WHERE km_source IS NULL AND km_error IS NOT NULL AND business_id = :business ORDER BY rowid DESC LIMIT 1) AS last_error
           FROM visit WHERE km_source IS NULL AND business_id = :business`,
        )
        .first<{ n: number; last_error: string | null }>(),
    ]);
    return { baseAddress: base, travel: { visitsMissingKm: missing?.n ?? 0, lastError: missing?.last_error ?? null } };
  };

  r.get("/", async (c) => c.json(await view(c.var.db)));

  r.put("/", async (c) => {
    const db = c.var.db;
    const b = ((await c.req.json().catch(() => null)) ?? {}) as { baseAddress?: unknown };
    const address = typeof b.baseAddress === "string" ? b.baseAddress.trim().replace(/\s+/g, " ") : "";
    if (!address) return c.json({ error: "base_address_required" }, 400);
    if (address.length > 300) return c.json({ error: "base_address_too_long" }, 400);
    await db
      .prepare("INSERT INTO app_setting (business_id, key, value) VALUES (:business, ?, ?) ON CONFLICT (business_id, key) DO UPDATE SET value = excluded.value")
      .bind(BASE_ADDRESS_KEY, address)
      .run();
    // Visits still missing km get another go with the new base. Figures already worked out stay:
    // those trips really did start from the old base.
    const ids = await queueLookups(db, "km_source IS NULL", [], c.var.deps.clock.now());
    const body = await view(db);
    await calculateAfterResponse(c, ids);
    return c.json(body);
  });

  return r;
}
