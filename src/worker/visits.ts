import { Hono } from "hono";
import { isOpen, waitsForFee, type JobStatus } from "../domain/job-lifecycle";
import type { AppContext } from "./app";
import { requireRole } from "./auth";
import type { BusinessDb } from "./business";
import { selectByIds } from "./by-ids";
import { closeOutsFor } from "./close-out";
import { applyJobEvent, recordJobNote } from "./jobs";
import { calculateAfterResponse, InvalidKm, isFrozen, KM_SET_BY_JOIN, KM_SET_BY_NAME, parseKm, queueVisitLookup, toTravel, type TravelRow, type VisitTravel } from "./travel";

export interface Visit {
  id: string;
  jobId: string;
  technician: { id: string; name: string };
  date: string;
  /** Null on a Visit that was copied from Bigin, which has a day and no time. */
  startTime: string | null;
  durationMinutes: number;
  status: string;
  travel: VisitTravel;
}

export interface OverlapWarning {
  visitId: string;
  jobNumber: number;
  startTime: string;
  endTime: string;
}

const DEFAULT_DURATION = 120;
type VisitRow = TravelRow & { id: string; job_id: string; technician_id: string; technician_name: string; date: string; start_time: string; duration_minutes: number; status: string };
/** Whoever Bigin says goes there may have no login here: then only their name is known. */
export const TECHNICIAN_NAME = "COALESCE((SELECT technician_name FROM visit_bigin WHERE visit_id = v.id), u.name)";
const VISIT_SELECT = `SELECT v.*, ${TECHNICIAN_NAME} AS technician_name, ${KM_SET_BY_NAME} FROM visit v JOIN app_user u ON u.id = v.technician_id ${KM_SET_BY_JOIN}`;
const toVisit = (r: VisitRow): Visit => ({
  id: r.id,
  jobId: r.job_id,
  technician: { id: r.technician_id, name: r.technician_name },
  date: r.date,
  startTime: r.start_time || null,
  durationMinutes: r.duration_minutes,
  status: r.status,
  travel: toTravel(r),
});

class Invalid extends Error {}

function validDate(v: unknown): string {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Invalid("invalid_date");
  const d = new Date(`${v}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) throw new Invalid("invalid_date");
  return v;
}
function validTime(v: unknown): string {
  if (typeof v !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) throw new Invalid("invalid_time");
  return v;
}
function validDuration(v: unknown): number {
  if (v === undefined || v === null) return DEFAULT_DURATION;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 15 || v > 12 * 60) throw new Invalid("invalid_duration");
  return v;
}

const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const describeSlot = (date: string, start: string | null) => [describeDay(date), start].filter(Boolean).join(" ");
export function describeDay(date: string) {
  const d = new Date(`${date}T00:00:00Z`);
  return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}
function describe(date: string, start: string | null, techName: string) {
  return `${describeSlot(date, start)} with ${techName}`;
}

export interface Stamp {
  status: string;
  at: number;
  lat: number | null;
  lng: number | null;
  accuracyMeters: number | null;
}
export async function stampsFor(db: BusinessDb, visitIds: string[]): Promise<Map<string, Stamp[]>> {
  const out = new Map<string, Stamp[]>(visitIds.map((id) => [id, []]));
  if (visitIds.length === 0) return out;
  type StampRow = { visit_id: string; status: string; at: number; lat: number | null; lng: number | null; accuracy_meters: number | null };
  const [stamps] = await selectByIds<[StampRow[]]>(
    db,
    visitIds,
    "SELECT visit_id, status, at, lat, lng, accuracy_meters FROM visit_stamp WHERE visit_id IN (:ids) ORDER BY at, rowid",
  );
  for (const r of stamps) out.get(r.visit_id)?.push({ status: r.status, at: r.at, lat: r.lat, lng: r.lng, accuracyMeters: r.accuracy_meters });
  return out;
}

async function technician(db: BusinessDb, id: unknown) {
  if (typeof id !== "string") throw new Invalid("technician_required");
  const t = await db.prepare("SELECT id, name FROM app_user WHERE id = ? AND role = 'technician' AND active = 1 AND business_id = :business").bind(id).first<{ id: string; name: string }>();
  if (!t) throw new Invalid("technician_required");
  return t;
}

async function overlaps(db: BusinessDb, techId: string, date: string, start: string | null, duration: number, exceptId: string): Promise<OverlapWarning[]> {
  if (!start) return [];
  const { results } = await db
    .prepare("SELECT v.id, v.start_time, v.duration_minutes, j.number FROM visit v JOIN job j ON j.id = v.job_id WHERE v.technician_id = ? AND v.date = ? AND v.id != ? AND v.start_time != '' AND v.business_id = :business")
    .bind(techId, date, exceptId)
    .all<{ id: string; start_time: string; duration_minutes: number; number: number }>();
  const s = minutes(start);
  const e = s + duration;
  return results
    .filter((v) => minutes(v.start_time) < e && s < minutes(v.start_time) + v.duration_minutes)
    .map((v) => ({ visitId: v.id, jobNumber: v.number, startTime: v.start_time, endTime: hhmm(minutes(v.start_time) + v.duration_minutes) }));
}

async function loadVisit(db: BusinessDb, id: string) {
  const r = await db.prepare(`${VISIT_SELECT} WHERE v.id = ? AND v.business_id = :business`).bind(id).first<VisitRow>();
  return r ? toVisit(r) : null;
}

const jobStatus = (db: BusinessDb, id: string) =>
  db.prepare("SELECT status, fee_before_visit, fee_paid_at FROM job WHERE id = ? AND business_id = :business").bind(id).first<{ status: JobStatus; fee_before_visit: number; fee_paid_at: number | null }>();

/** Routes under /jobs/:id/visits. */
export function jobVisitRoutes() {
  const r = new Hono<AppContext>();
  r.use(requireRole("office"));
  r.onError((err, c) => (err instanceof Invalid ? c.json({ error: err.message }, 400) : Promise.reject(err)));

  r.get("/:jobId/visits", async (c) => {
    const { results } = await c.var.db.prepare(`${VISIT_SELECT} WHERE v.job_id = ? AND v.business_id = :business ORDER BY v.date, v.start_time`).bind(c.req.param("jobId")).all<VisitRow>();
    if (results.length === 0 && !(await jobStatus(c.var.db, c.req.param("jobId")))) return c.json({ error: "not_found" }, 404);
    const ids = results.map((v) => v.id);
    const [stamps, closeOuts] = await Promise.all([stampsFor(c.var.db, ids), closeOutsFor(c.var.db, ids, { withPrices: true })]);
    return c.json(results.map((v) => ({ ...toVisit(v), stamps: stamps.get(v.id) ?? [], closeOut: closeOuts.get(v.id) })));
  });

  r.post("/:jobId/visits", async (c) => {
    const db = c.var.db;
    const jobId = c.req.param("jobId");
    const job = await jobStatus(db, jobId);
    if (!job) return c.json({ error: "not_found" }, 404);
    if (!isOpen(job.status)) return c.json({ error: "job_not_open" }, 400);

    const b = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    const tech = await technician(db, b.technicianId);
    const date = validDate(b.date);
    const start = validTime(b.startTime);
    const duration = validDuration(b.durationMinutes);
    // The client pays first. The Office can still book it, once it has seen that the fee isn't paid.
    if (b.withoutFee !== true && waitsForFee({ status: job.status, feeBeforeVisit: job.fee_before_visit === 1, feePaid: job.fee_paid_at !== null })) return c.json({ error: "fee_not_paid" }, 400);

    const id = crypto.randomUUID();
    const warnings = await overlaps(db, tech.id, date, start, duration, id);
    await db
      .prepare("INSERT INTO visit (id, business_id, job_id, technician_id, date, start_time, duration_minutes, created_at, created_by) VALUES (?, :business, ?, ?, ?, ?, ?, ?, ?)")
      .bind(id, jobId, tech.id, date, start, duration, c.var.deps.clock.now(), c.var.user.id)
      .run();
    await recordJobNote(c, jobId, "visit", `Visit booked: ${describe(date, start, tech.name)}`);
    await applyJobEvent(c, jobId, { type: "visitBooked" });

    // Travel km is looked up after the response, so booking never waits on the maps service.
    const queued = c.var.deps.features.travelKm ? await queueVisitLookup(db, id, c.var.deps.clock.now()) : [];
    const body = { visit: await loadVisit(db, id), warnings };
    await calculateAfterResponse(c, queued);
    return c.json(body, 201);
  });

  return r;
}

/** Routes under /visits and /schedule. */
export function visitRoutes() {
  const r = new Hono<AppContext>();
  r.use(requireRole("office"));
  r.onError((err, c) => (err instanceof Invalid ? c.json({ error: err.message }, 400) : Promise.reject(err)));

  r.patch("/visits/:id", async (c) => {
    const db = c.var.db;
    const before = await loadVisit(db, c.req.param("id"));
    if (!before) return c.json({ error: "not_found" }, 404);
    // Once the Technician has set off, the Visit and its stamps belong to them; only a Scheduled Visit can be moved.
    if (before.status !== "Scheduled") return c.json({ error: "visit_not_editable" }, 400);
    const b = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    const tech = b.technicianId !== undefined ? await technician(db, b.technicianId) : before.technician;
    const date = b.date !== undefined ? validDate(b.date) : before.date;
    const start = b.startTime !== undefined ? validTime(b.startTime) : before.startTime;
    const duration = b.durationMinutes !== undefined ? validDuration(b.durationMinutes) : before.durationMinutes;

    const warnings = await overlaps(db, tech.id, date, start, duration, before.id);
    await db.batch([
      db.prepare("UPDATE visit SET technician_id = ?, date = ?, start_time = ?, duration_minutes = ? WHERE id = ? AND business_id = :business").bind(tech.id, date, start ?? "", duration, before.id),
      // It has a technician of ours now, so the name from Bigin no longer counts.
      ...(b.technicianId !== undefined ? [db.prepare("UPDATE visit_bigin SET technician_name = NULL WHERE visit_id = ? AND business_id = :business").bind(before.id)] : []),
    ]);
    const was = describe(before.date, before.startTime, before.technician.name);
    const now = describe(date, start, tech.name);
    if (was !== now) await recordJobNote(c, before.jobId, "visit", `Visit moved: ${was} → ${now}`);
    return c.json({ visit: await loadVisit(db, before.id), warnings });
  });

  /** The Office types the round trip in by hand ({roundTripKm: 42.5}), or asks for it to be worked out again ({roundTripKm: null}). */
  r.patch("/visits/:id/km", async (c) => {
    const db = c.var.db;
    const before = await loadVisit(db, c.req.param("id"));
    if (!before) return c.json({ error: "not_found" }, 404);
    const b = ((await c.req.json().catch(() => null)) ?? {}) as { roundTripKm?: unknown };
    if (!("roundTripKm" in b)) return c.json({ error: "invalid_km" }, 400);
    let value;
    try {
      value = parseKm(b.roundTripKm);
    } catch (e) {
      if (e instanceof InvalidKm) return c.json({ error: e.message }, 400);
      throw e;
    }
    const now = c.var.deps.clock.now();
    const slot = `${describeSlot(before.date, before.startTime)} Visit`;
    const was = before.travel.roundTripKm === null ? "missing" : `${before.travel.roundTripKm.toFixed(1)} km`;

    if (value === null || value === undefined) {
      const job = await jobStatus(db, before.jobId);
      if (job && isFrozen(job.status)) return c.json({ error: "km_frozen" }, 400);
      // Drop the typed-in figure's ownership so the lookup may replace it.
      await db.prepare("UPDATE visit SET km_source = NULL WHERE id = ? AND business_id = :business").bind(before.id).run();
      const queued = await queueVisitLookup(db, before.id, now);
      await recordJobNote(c, before.jobId, "visit", `Travel km to be worked out again (${slot}; was ${was})`);
      const body = await loadVisit(db, before.id);
      await calculateAfterResponse(c, queued);
      return c.json(body);
    }

    await db
      .prepare(
        `UPDATE visit SET outbound_km = NULL, return_km = NULL, round_trip_km = ?, km_source = 'office', km_set_by = ?, km_set_at = ?,
           km_method = NULL, km_error = NULL, km_attempts = 0, km_next_attempt_at = NULL WHERE id = ? AND business_id = :business`,
      )
      .bind(value, c.var.user.id, now, before.id)
      .run();
    await recordJobNote(c, before.jobId, "visit", `Travel km entered by hand: ${value.toFixed(1)} km (${slot}; was ${was})`);
    return c.json(await loadVisit(db, before.id));
  });

  r.get("/technicians", async (c) => {
    const { results } = await c.var.db.prepare("SELECT id, name FROM app_user WHERE role = 'technician' AND active = 1 AND business_id = :business ORDER BY name").all();
    return c.json(results);
  });

  r.get("/schedule", async (c) => {
    const from = validDate(c.req.query("from"));
    const to = validDate(c.req.query("to"));
    const db = c.var.db;
    const [techs, visits] = await db.batch([
      // Someone whose login was switched off stays on the days that they still have visits.
      db
        .prepare(
          `SELECT id, name FROM app_user u WHERE business_id = :business AND is_system = 0
             AND ((role = 'technician' AND active = 1) OR EXISTS (SELECT 1 FROM visit v WHERE v.technician_id = u.id AND v.date BETWEEN ? AND ?)) ORDER BY name`,
        )
        .bind(from, to),
      db
        .prepare(
          `SELECT v.id, v.job_id, v.technician_id, v.date, v.start_time, v.duration_minutes, v.status, vb.technician_name,
                  j.number, j.service_suburb, j.appliance_type, cu.name AS customer_name
           FROM visit v JOIN job j ON j.id = v.job_id JOIN contact cu ON cu.id = j.customer_id LEFT JOIN visit_bigin vb ON vb.visit_id = v.id
           WHERE v.date BETWEEN ? AND ? AND v.business_id = :business ORDER BY v.date, v.start_time`,
        )
        .bind(from, to),
    ]);
    // Someone in Bigin without a login here gets a list of their own, under their name.
    const planned = visits!.results as Record<string, any>[];
    const byName = (name: string) => `bigin:${name}`;
    const names = [...new Set(planned.flatMap((v) => v.technician_name ?? []))].sort();
    return c.json({
      technicians: [...techs!.results, ...names.map((name) => ({ id: byName(name), name }))],
      visits: planned.map((v) => ({
        id: v.id, jobId: v.job_id, technicianId: v.technician_name ? byName(v.technician_name) : v.technician_id, date: v.date, startTime: v.start_time || null,
        durationMinutes: v.duration_minutes, status: v.status, jobNumber: v.number, customerName: v.customer_name,
        suburb: v.service_suburb, applianceType: v.appliance_type,
      })),
    });
  });

  return r;
}
