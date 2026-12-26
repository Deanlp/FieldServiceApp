import { Hono } from "hono";
import { isOpen, jobLabels, waitsForFee, type JobStatus } from "../domain/job-lifecycle";
import type { AppContext } from "./app";
import { requireRole } from "./auth";
import type { BusinessDb } from "./business";
import { closeOutsFor, correctReport, fillInReport, InvalidReport, readReport, reportForm } from "./close-out";
import { applyJobEvent, jobNote, recordJobNote, WAITS_FOR_FEE, type Ctx } from "./jobs";
import { capeTownDate } from "./my";
import { TECHNICIAN_NAME } from "./sql";
import { calculateAfterResponse, InvalidKm, isFrozen, KM_SET_BY_JOIN, KM_SET_BY_NAME, parseKm, queueVisitLookup, toTravel, type TravelRow, type VisitTravel } from "./travel";

export interface Visit {
  id: string;
  jobId: string;
  technician: { id: string; name: string };
  date: string;
  /** "Planned" until the report is in, then "Done". */
  status: string;
  travel: VisitTravel;
}

type VisitRow = TravelRow & { id: string; job_id: string; technician_id: string; technician_name: string; date: string; status: string };
const VISIT_SELECT = `SELECT v.*, ${TECHNICIAN_NAME} AS technician_name, ${KM_SET_BY_NAME} FROM visit v JOIN app_user u ON u.id = v.technician_id ${KM_SET_BY_JOIN}`;
const toVisit = (r: VisitRow): Visit => ({
  id: r.id,
  jobId: r.job_id,
  technician: { id: r.technician_id, name: r.technician_name },
  date: r.date,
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
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function describeDay(date: string) {
  const d = new Date(`${date}T00:00:00Z`);
  return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}
const describe = (date: string, techName: string) => `${describeDay(date)} with ${techName}`;

/** The last place in a day. It is asked for in the same statement that saves the Visit, so two people can't get the same one. */
export const atTheEnd = (technician: string, date: string) => `(SELECT COALESCE(MAX(position), 0) + 1 FROM visit WHERE technician_id = ${technician} AND date = ${date} AND business_id = :business)`;

/** A Visit that still has to happen, without anything that was already added to it on site. */
const UNTOUCHED = "status = 'Planned' AND NOT EXISTS (SELECT 1 FROM photo WHERE visit_id = visit.id)";

/**
 * Remembers who had a Visit, when the change just before it in the same batch took it from them: they may have been there,
 * with a report on their phone that hasn't been sent yet.
 */
const wasWith = (db: BusinessDb, visit: { id: string; jobId: string; date: string }, technicianId: string) =>
  db
    .prepare("INSERT OR REPLACE INTO visit_before (visit_id, technician_id, business_id, job_id, date) SELECT ?, ?, :business, ?, ? WHERE changes() > 0")
    .bind(visit.id, technicianId, visit.jobId, visit.date);

/** Takes a Visit off its day, and says so in the history. False when it was done, or started, in the meantime. */
async function takeOff(c: Ctx, visit: { id: string; jobId: string; date: string; technicianId: string; technician: string }): Promise<boolean> {
  const [gone] = await c.var.db.batch([
    c.var.db.prepare(`DELETE FROM visit WHERE id = ? AND ${UNTOUCHED} AND business_id = :business`).bind(visit.id),
    wasWith(c.var.db, visit, visit.technicianId),
    jobNote(c, visit.jobId, "visit", `Visit taken off: ${describe(visit.date, visit.technician)}`, "changes() > 0"),
  ]);
  return (gone?.meta.changes ?? 0) > 0;
}

/** For a Job that nobody has to drive to any more. A Visit of today or earlier stays: its report may still come in. */
export async function takeOffLaterDays(c: Ctx, jobId: string) {
  const { results } = await c.var.db
    .prepare(`SELECT v.id, v.job_id AS jobId, v.date, v.technician_id AS technicianId, ${TECHNICIAN_NAME} AS technician FROM visit v JOIN app_user u ON u.id = v.technician_id WHERE v.job_id = ? AND v.status = 'Planned' AND v.date > ? AND v.business_id = :business`)
    .bind(jobId, capeTownDate(c.var.deps.clock.now()))
    .all<{ id: string; jobId: string; date: string; technicianId: string; technician: string }>();
  for (const visit of results) await takeOff(c, visit);
}

async function technician(db: BusinessDb, id: unknown) {
  if (typeof id !== "string") throw new Invalid("technician_required");
  const t = await db.prepare("SELECT id, name FROM app_user WHERE id = ? AND role = 'technician' AND active = 1 AND business_id = :business").bind(id).first<{ id: string; name: string }>();
  if (!t) throw new Invalid("technician_required");
  return t;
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
    const { results } = await c.var.db.prepare(`${VISIT_SELECT} WHERE v.job_id = ? AND v.business_id = :business ORDER BY v.date, v.position, v.created_at`).bind(c.req.param("jobId")).all<VisitRow>();
    if (results.length === 0 && !(await jobStatus(c.var.db, c.req.param("jobId")))) return c.json({ error: "not_found" }, 404);
    const ids = results.map((v) => v.id);
    const closeOuts = await closeOutsFor(c.var.db, ids, { withPrices: true });
    return c.json(results.map((v) => ({ ...toVisit(v), closeOut: closeOuts.get(v.id) })));
  });

  /** Puts a Job at the end of a technician's day. A Job can have many Visits, but only one that still has to happen. */
  r.post("/:jobId/visits", async (c) => {
    const db = c.var.db;
    const jobId = c.req.param("jobId");
    const job = await jobStatus(db, jobId);
    if (!job) return c.json({ error: "not_found" }, 404);
    if (!isOpen(job.status)) return c.json({ error: "job_not_open" }, 400);

    const b = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    const tech = await technician(db, b.technicianId);
    const date = validDate(b.date);
    // The client pays first. The Office can still book it, once it has seen that the fee isn't paid.
    if (b.withoutFee !== true && waitsForFee({ status: job.status, feeBeforeVisit: job.fee_before_visit === 1, feePaid: job.fee_paid_at !== null })) return c.json({ error: "fee_not_paid" }, 400);

    const id = crypto.randomUUID();
    const saved = await db
      .prepare(
        `INSERT INTO visit (id, business_id, job_id, technician_id, date, start_time, duration_minutes, position, status, created_at, created_by)
         SELECT ?1, :business, ?2, ?3, ?4, '', 0, ${atTheEnd("?3", "?4")}, 'Planned', ?5, ?6
         WHERE NOT EXISTS (SELECT 1 FROM visit WHERE job_id = ?2 AND status = 'Planned' AND business_id = :business)`,
      )
      .bind(id, jobId, tech.id, date, c.var.deps.clock.now(), c.var.user.id)
      .run();
    if (saved.meta.changes === 0) return c.json({ error: "visit_already_planned" }, 409);
    await recordJobNote(c, jobId, "visit", `Visit booked: ${describe(date, tech.name)}`);
    await applyJobEvent(c, jobId, { type: "visitBooked" });

    // Travel km is looked up after the response, so booking never waits on the maps service.
    const queued = c.var.deps.features.travelKm ? await queueVisitLookup(db, id, c.var.deps.clock.now()) : [];
    const body = await loadVisit(db, id);
    await calculateAfterResponse(c, queued);
    return c.json(body, 201);
  });

  return r;
}

/** Routes under /visits and /schedule. */
export function visitRoutes() {
  const r = new Hono<AppContext>();
  r.use(requireRole("office"));
  r.onError((err, c) => (err instanceof Invalid || err instanceof InvalidReport ? c.json({ error: err.message }, 400) : Promise.reject(err)));

  /** Moves a planned Visit to another day or technician, where it goes at the end. */
  r.patch("/visits/:id", async (c) => {
    const db = c.var.db;
    const before = await loadVisit(db, c.req.param("id"));
    if (!before) return c.json({ error: "not_found" }, 404);
    const b = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    const tech = b.technicianId !== undefined ? await technician(db, b.technicianId) : before.technician;
    const date = b.date !== undefined ? validDate(b.date) : before.date;

    const was = describe(before.date, before.technician.name);
    const now = describe(date, tech.name);
    const [moved] = await db.batch([
      db
        .prepare(
          `UPDATE visit SET technician_id = ?1, date = ?2, position = iif(technician_id = ?1 AND date = ?2, position, ${atTheEnd("?1", "?2")})
           WHERE id = ?3 AND status = 'Planned' AND business_id = :business`,
        )
        .bind(tech.id, date, before.id),
      ...(was === now ? [] : [jobNote(c, before.jobId, "visit", `Visit moved: ${was} → ${now}`, "changes() > 0")]),
      ...(tech.id === before.technician.id ? [] : [wasWith(db, before, before.technician.id)]),
    ]);
    // Once the report is in, the Visit happened as it did.
    if (moved!.meta.changes === 0) return c.json({ error: "visit_not_editable" }, 400);
    // It has a technician of ours now, so the name from Bigin no longer counts.
    if (b.technicianId !== undefined) await db.prepare("UPDATE visit_bigin SET technician_name = NULL WHERE visit_id = ? AND business_id = :business").bind(before.id).run();
    return c.json(await loadVisit(db, before.id));
  });

  /**
   * One stop up or down in the day, as the day is now: {to: "earlier"} or {to: "later"}. The whole day gets its numbers again
   * in one statement, so what somebody else added or moved in the meantime keeps its place.
   */
  r.post("/visits/:id/move", async (c) => {
    const db = c.var.db;
    const visit = await loadVisit(db, c.req.param("id"));
    if (!visit) return c.json({ error: "not_found" }, 404);
    const { to } = ((await c.req.json().catch(() => null)) ?? {}) as { to?: unknown };
    if (to !== "earlier" && to !== "later") return c.json({ error: "unknown_move" }, 400);
    if (visit.status !== "Planned") return c.json({ error: "visit_not_editable" }, 400);
    await db
      .prepare(
        `WITH day AS (
           SELECT o.id, ROW_NUMBER() OVER (ORDER BY o.position, o.created_at, o.id) AS place
           FROM visit v LEFT JOIN visit_bigin vb ON vb.visit_id = v.id
           JOIN visit o ON o.technician_id = v.technician_id AND o.date = v.date LEFT JOIN visit_bigin ob ON ob.visit_id = o.id
           WHERE v.id = ?1 AND v.business_id = :business AND o.business_id = :business AND ob.technician_name IS vb.technician_name
         ), ranked AS (SELECT id, ROW_NUMBER() OVER (ORDER BY place + iif(id = ?1, ?2, 0)) AS place FROM day)
         UPDATE visit SET position = ranked.place FROM ranked WHERE ranked.id = visit.id AND visit.business_id = :business`,
      )
      .bind(visit.id, to === "earlier" ? -1.5 : 1.5)
      .run();
    return c.json({ ok: true });
  });

  /** Takes a planned Visit off its day. The Job goes back to To book, unless something else holds it. */
  r.delete("/visits/:id", async (c) => {
    const visit = await loadVisit(c.var.db, c.req.param("id"));
    if (!visit) return c.json({ error: "not_found" }, 404);
    if (visit.status !== "Planned") return c.json({ error: "visit_not_editable" }, 400);
    if (!(await takeOff(c, { ...visit, technicianId: visit.technician.id, technician: visit.technician.name }))) return c.json({ error: "visit_started" }, 409);
    await applyJobEvent(c, visit.jobId, { type: "visitTakenOff" });
    return c.json({ ok: true });
  });

  /** What the form for the report starts with. */
  r.get("/visits/:id/close-out", async (c) => {
    const form = await reportForm(c.var.db, c.req.param("id"), c.var.user.id);
    return form ? c.json(form) : c.json({ error: "not_found" }, 404);
  });

  /** The Office fills in a report for the Technician, or corrects one. The history says what it was. */
  r.put("/visits/:id/close-out", async (c) => {
    const visit = await reportForm(c.var.db, c.req.param("id"), c.var.user.id);
    if (!visit) return c.json({ error: "not_found" }, 404);
    if (!isOpen((await jobStatus(c.var.db, visit.jobId))!.status)) return c.json({ error: "job_not_open" }, 400);
    const report = readReport(await c.req.json().catch(() => null), visit);
    const saved = visit.status === "Planned" ? await fillInReport(c, visit, report) : await correctReport(c, visit, report);
    return saved ? c.json(await loadVisit(c.var.db, visit.id)) : c.json({ error: "conflict" }, 409);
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
    const slot = `${describeDay(before.date)} Visit`;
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

  /** The planner: each technician's stops from one day to another, in driving order, and the Jobs that wait to be booked. */
  r.get("/schedule", async (c) => {
    const from = validDate(c.req.query("from"));
    const to = validDate(c.req.query("to"));
    const db = c.var.db;
    const JOB = "j.id AS job_id, j.number, j.service_line, j.service_suburb, j.appliance_type, j.brand, cu.name AS customer_name, EXISTS (SELECT 1 FROM job_bigin b WHERE b.job_id = j.id AND b.here_at IS NULL) AS from_bigin";
    const beenThere = "EXISTS (SELECT 1 FROM visit d WHERE d.job_id = j.id AND d.status = 'Done')";
    const [techs, visits, waiting] = await db.batch<any>([
      // Someone whose login was switched off stays on the days that they still have visits.
      db
        .prepare(
          `SELECT id, name, (role = 'technician' AND active = 1) AS works FROM app_user u WHERE business_id = :business AND is_system = 0
             AND ((role = 'technician' AND active = 1) OR EXISTS (SELECT 1 FROM visit v WHERE v.technician_id = u.id AND v.date BETWEEN ? AND ?)) ORDER BY name`,
        )
        .bind(from, to),
      db
        .prepare(
          `SELECT v.id, v.technician_id, v.date, v.status, vb.technician_name, ${JOB}, (v.status = 'Planned' AND ${beenThere}) AS is_return
           FROM visit v JOIN job j ON j.id = v.job_id JOIN contact cu ON cu.id = j.customer_id LEFT JOIN visit_bigin vb ON vb.visit_id = v.id
           WHERE v.date BETWEEN ? AND ? AND v.business_id = :business ORDER BY v.date, v.position, v.created_at, v.id`,
        )
        .bind(from, to),
      // Those that can be booked now come first, and then the one that waits longest.
      db.prepare(
        `SELECT ${JOB}, j.fee_before_visit, j.fee_paid_at, j.in_workshop, ${beenThere} AS is_return, bv.date AS on_day, bv.technician AS on_day_with
         FROM job j JOIN contact cu ON cu.id = j.customer_id
         LEFT JOIN (SELECT v.job_id, MIN(v.date) AS date, ${TECHNICIAN_NAME} AS technician FROM visit v JOIN app_user u ON u.id = v.technician_id WHERE v.status = 'Planned' AND v.business_id = :business GROUP BY v.job_id) bv ON bv.job_id = j.id
         WHERE j.status = 'To book' AND j.business_id = :business ORDER BY ${WAITS_FOR_FEE}, j.number LIMIT 200`,
      ),
    ]);
    const job = (r: any) => ({
      jobId: r.job_id, jobNumber: r.number, customerName: r.customer_name, address: { line: r.service_line, suburb: r.service_suburb },
      appliance: { type: r.appliance_type, brand: r.brand }, isReturn: r.is_return === 1, fromBigin: r.from_bigin === 1,
    });
    // Someone in Bigin without a login here gets a list of their own, under their name.
    const byName = (name: string) => `bigin:${name}`;
    const names = [...new Set<string>(visits!.results.flatMap((v) => v.technician_name ?? []))].sort();
    return c.json({
      technicians: [...techs!.results.map((t) => ({ id: t.id, name: t.name, canBePlanned: t.works === 1 })), ...names.map((name) => ({ id: byName(name), name, canBePlanned: false }))],
      visits: visits!.results.map((v) => ({ ...job(v), id: v.id, technicianId: v.technician_name ? byName(v.technician_name) : v.technician_id, date: v.date, status: v.status })),
      toBook: waiting!.results.map((j) => ({
        ...job(j),
        labels: jobLabels({ status: "To book", feeBeforeVisit: j.fee_before_visit === 1, feePaid: j.fee_paid_at !== null, inWorkshop: j.in_workshop === 1 }),
        // A Visit of today or earlier whose report never came in: it has to be moved or taken off first.
        planned: j.on_day ? { date: j.on_day, technician: j.on_day_with } : null,
      })),
    });
  });

  return r;
}
