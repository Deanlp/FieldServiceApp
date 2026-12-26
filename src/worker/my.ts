import { Hono } from "hono";
import type { AppContext } from "./app";
import type { BusinessDb } from "./business";
import { selectByIds } from "./by-ids";
import { closeOutsFor, InvalidReport, readReport, reportForm, sendReport } from "./close-out";
import { jobIdOf, jobNote, type Ctx } from "./jobs";
import { partsForTechnician } from "./parts";
import { photosOf } from "./photos";
import { InvalidKm, parseKm } from "./travel";
import { describeDay } from "./visits";
import { HAS_TODO, IS_ASSIGNED, MAY_OPEN, TECHNICIAN_NAME } from "./sql";

async function ownVisit(db: BusinessDb, visitId: string, userId: string) {
  return db
    .prepare(
      "SELECT id, status FROM visit WHERE id = ? AND technician_id = ? AND business_id = :business",
    )
    .bind(visitId, userId)
    .first<{ id: string; status: string }>();
}

/** The phone numbers of each Contact, the first one first. */
async function phonesOf(db: BusinessDb, contactIds: string[]) {
  const [rows] = await selectByIds<[{ contact_id: string; phone: string }[]]>(
    db,
    [...new Set(contactIds)],
    "SELECT p.contact_id, COALESCE(p.e164, p.as_typed) AS phone FROM contact_phone p JOIN contact c ON c.id = p.contact_id WHERE p.contact_id IN (:ids) AND c.business_id = :business ORDER BY p.position",
  );
  return (id: string) => rows.filter((p) => p.contact_id === id).map((p) => p.phone);
}

const FROM_BIGIN = "EXISTS (SELECT 1 FROM job_bigin WHERE job_id = j.id AND here_at IS NULL) AS from_bigin";

/**
 * Someone's own work, whatever their role: only the Jobs they may open (`MAY_OPEN`), and only what is needed on site (#46).
 * They see the partner's name, because of the release form, and the billing contact's name and number, because "Job finished" can go to
 * them. Prices, the fee, partner and order numbers, suppliers and email addresses are never selected here (POPIA: need-to-know).
 */
export function myRoutes() {
  const r = new Hono<AppContext>();

  /** The Jobs they may open: those that are only assigned to them first, and then by the last of their Visits. */
  r.get("/jobs", async (c) => {
    const { results } = await c.var.db
      .prepare(
        `SELECT j.number, j.status, j.appliance_type, j.brand, j.service_suburb, cu.name AS customer_name, pt.name AS partner,
           ${IS_ASSIGNED("j.id", "?1")} AS assigned, ${HAS_TODO("j.id", "?1")} AS has_todo, (SELECT MAX(date) FROM visit WHERE job_id = j.id AND technician_id = ?1) AS last_visit
         FROM job j JOIN contact cu ON cu.id = j.customer_id LEFT JOIN partner pt ON pt.id = j.partner_id
         WHERE j.business_id = :business AND j.id IN (SELECT job_id FROM visit WHERE technician_id = ?1 UNION SELECT job_id FROM job_assigned WHERE user_id = ?1 UNION SELECT job_id FROM todo WHERE for_user = ?1 AND done_at IS NULL)
           AND ${MAY_OPEN("j.id", "?1")}
         ORDER BY last_visit IS NOT NULL, last_visit DESC, j.number DESC LIMIT 200`,
      )
      .bind(c.var.user.id)
      .all<{ number: number; status: string; appliance_type: string; brand: string | null; service_suburb: string; customer_name: string; partner: string | null; assigned: number; has_todo: number; last_visit: string | null }>();
    return c.json(
      results.map((j) => ({
        number: j.number,
        status: j.status,
        appliance: { type: j.appliance_type, brand: j.brand },
        suburb: j.service_suburb,
        customerName: j.customer_name,
        partner: j.partner,
        assigned: j.assigned === 1,
        hasTodo: j.has_todo === 1,
        lastVisit: j.last_visit,
      })),
    );
  });

  /** One of those Jobs with everything that happened on it, by its number ("AR9010") or its id. Anybody else's Job answers 404. */
  r.get("/jobs/:id", async (c) => {
    const db = c.var.db;
    const me = c.var.user.id;
    const id = await jobIdOf(db, c.req.param("id"));
    const j = await db
      .prepare(
        `SELECT j.id, j.number, j.status, j.service_line, j.service_suburb, j.appliance_type, j.brand, j.model, j.serial_number, j.purchase_date, j.reported_fault,
           j.fault_category, iif(j.status = 'Closed', NULL, j.gate_code) AS gate_code, j.customer_id, cu.name AS customer_name, j.payer_id, pa.name AS payer_name, pt.name AS partner, pt.shows_release_form, ${FROM_BIGIN}
         FROM job j JOIN contact cu ON cu.id = j.customer_id JOIN contact pa ON pa.id = j.payer_id LEFT JOIN partner pt ON pt.id = j.partner_id
         WHERE j.id = ?1 AND j.business_id = :business AND ${MAY_OPEN("j.id", "?2")}`,
      )
      .bind(id, me)
      .first<Record<string, any>>();
    if (!j) return c.json({ error: "not_found" }, 404);

    const { results: visits } = await db
      .prepare(
        `SELECT v.id, v.date, v.status, v.technician_id, ${TECHNICIAN_NAME} AS technician_name
         FROM visit v JOIN app_user u ON u.id = v.technician_id WHERE v.job_id = ? AND v.business_id = :business ORDER BY v.date DESC, v.position DESC, v.created_at DESC`,
      )
      .bind(j.id)
      .all<{ id: string; date: string; status: string; technician_id: string; technician_name: string }>();
    const [phones, parts, reports, photos] = await Promise.all([phonesOf(db, [j.customer_id, j.payer_id]), partsForTechnician(db, [j.id]), closeOutsFor(db, visits.map((v) => v.id)), photosOf(db, j.id, me)]);
    return c.json({
      id: j.id,
      number: j.number,
      status: j.status,
      // Until the switch, what happens on a copied Job is written in Bigin (ADR 0016).
      fromBigin: j.from_bigin === 1,
      customer: { name: j.customer_name, phones: phones(j.customer_id) },
      billing: j.payer_id === j.customer_id ? null : { name: j.payer_name, phones: phones(j.payer_id) },
      partner: j.partner,
      address: { line: j.service_line, suburb: j.service_suburb },
      gateCode: j.gate_code,
      appliance: { type: j.appliance_type, brand: j.brand, model: j.model, serialNumber: j.serial_number, purchaseDate: j.purchase_date },
      reportedFault: j.reported_fault,
      faultCategory: j.fault_category,
      parts: parts.get(j.id),
      showsReleaseForm: j.shows_release_form === 1,
      photos,
      visits: visits.map((v) => ({ id: v.id, date: v.date, status: v.status, technicianName: v.technician_name, mine: v.technician_id === me, ...reports.get(v.id)! })),
    });
  });

  /** One day of theirs, in the order the Office set. */
  r.get("/visits", async (c) => {
    const db = c.var.db;
    const date = c.req.query("date") ?? capeTownDate(c.var.deps.clock.now());
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return c.json({ error: "invalid_date" }, 400);
    const { results } = await db
      .prepare(
        `SELECT v.id, v.date, v.status, j.id AS job_id, j.number, j.service_line, j.service_suburb, j.appliance_type, j.brand, j.reported_fault,
           iif(j.status = 'Closed' OR v.status = 'Done', NULL, j.gate_code) AS gate_code, j.customer_id, cu.name AS customer_name, pt.name AS partner, ${FROM_BIGIN},
           EXISTS (SELECT 1 FROM visit d WHERE d.job_id = j.id AND d.status = 'Done' AND d.id != v.id AND (v.status = 'Planned' OR d.date < v.date)) AS is_return
         FROM visit v JOIN job j ON j.id = v.job_id JOIN contact cu ON cu.id = j.customer_id LEFT JOIN partner pt ON pt.id = j.partner_id
         WHERE v.technician_id = ? AND v.date = ? AND v.business_id = :business ORDER BY v.position, v.created_at, v.id`,
      )
      .bind(c.var.user.id, date)
      .all<Record<string, any>>();
    const [phones, parts] = await Promise.all([phonesOf(db, results.map((v) => v.customer_id)), partsForTechnician(db, results.map((v) => v.job_id))]);
    return c.json(
      results.map((v) => ({
        id: v.id,
        date: v.date,
        status: v.status,
        fromBigin: v.from_bigin === 1,
        isReturn: v.is_return === 1,
        jobNumber: v.number,
        customer: { name: v.customer_name, phones: phones(v.customer_id) },
        partner: v.partner,
        address: { line: v.service_line, suburb: v.service_suburb },
        gateCode: v.gate_code,
        appliance: { type: v.appliance_type, brand: v.brand },
        reportedFault: v.reported_fault,
        /** Parts that have arrived for this Job and aren't fitted yet. */
        takeAlong: v.status === "Done" ? [] : parts.get(v.job_id)!.filter((p) => p.state === "Here").map(({ partNumber, description, quantity }) => ({ partNumber, description, quantity })),
      })),
    );
  });

  /**
   * The report of a Visit. `id` is made on the phone, so that a report that is sent again is saved once, and `date` is the day that
   * the phone had for it. The answer names the Visit that has the report: another one when this one wasn't theirs any more.
   */
  r.post("/visits/:id/close-out", async (c) => {
    const { db } = c.var;
    const b = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    let report, km: number | null | undefined;
    try {
      report = readReport(b);
      km = c.var.deps.features.travelKm ? parseKm(b.roundTripKm) : undefined;
    } catch (e) {
      if (e instanceof InvalidReport || e instanceof InvalidKm) return c.json({ error: e.message }, 400);
      throw e;
    }
    const id = b.id === undefined ? crypto.randomUUID() : b.id;
    if (typeof id !== "string" || !/^[0-9a-f-]{36}$/.test(id)) return c.json({ error: "invalid_report_id" }, 400);
    const seen = typeof b.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(b.date) ? b.date : null;

    // The Technician corrects the round trip (a detour, a road closed): theirs replaces the calculated figure.
    const setKm = (visit: { id: string; jobId: string; date: string }) =>
      typeof km !== "number"
        ? []
        : [
            db
              .prepare(
                `UPDATE visit SET outbound_km = NULL, return_km = NULL, round_trip_km = ?, km_source = 'technician', km_set_by = ?, km_set_at = ?,
                   km_method = NULL, km_error = NULL, km_attempts = 0, km_next_attempt_at = NULL WHERE id = ? AND report_id = ? AND business_id = :business`,
              )
              .bind(km, c.var.user.id, c.var.deps.clock.now(), visit.id, id),
            jobNote(c as unknown as Ctx, visit.jobId, "visit", `${c.var.user.name} entered travel km: ${km.toFixed(1)} km (${describeDay(visit.date)} Visit)`, "changes() > 0"),
          ];
    const sent = await sendReport(c as unknown as Ctx, c.req.param("id"), id, seen, report, setKm);
    if (!sent.ok) return c.json({ error: sent.error }, sent.error === "not_found" ? 404 : sent.error === "conflict" ? 409 : 400);
    return c.json({ id: sent.id, status: "Done", result: sent.result });
  });

  /** What the report of one of their Visits starts with, or says. The rest is on the Job. */
  r.get("/visits/:id", async (c) => {
    if (!(await ownVisit(c.var.db, c.req.param("id"), c.var.user.id))) return c.json({ error: "not_found" }, 404);
    return c.json(await reportForm(c.var.db, c.req.param("id"), c.var.user.id));
  });

  return r;
}

/** Today's date in Cape Town (UTC+2, no daylight saving). */
export function capeTownDate(nowMs: number): string {
  return new Date(nowMs + 2 * 3_600_000).toISOString().slice(0, 10);
}
