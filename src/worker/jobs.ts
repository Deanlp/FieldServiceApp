import { Hono } from "hono";
import type { PartStatus } from "../domain/bigin-job";
import { applyEvent, isOpen, jobLabels, type ClosingReason, type JobEvent, type JobState, type JobStatus } from "../domain/job-lifecycle";
import { parseJobRef } from "../domain/job-number";
import type { AppContext } from "./app";
import { requireRole } from "./auth";
import type { BusinessDb } from "./business";
import { capeTownDate } from "./my";
import { canonicalPicklistValue } from "./picklists";
import { calculateAfterResponse, joinAddress, queueJobLookups } from "./travel";

export const LEAD_CHANNELS = ["Partner", "Website", "Google", "Repeat", "Word of mouth", "Other"] as const;
export type LeadChannel = (typeof LEAD_CHANNELS)[number];

interface ContactSummary {
  id: string;
  name: string;
}

export interface Job {
  id: string;
  number: number;
  status: string;
  customer: ContactSummary;
  payer: ContactSummary;
  /** Null when the Job came direct. */
  partner: { id: string; name: string; showsReleaseForm: boolean; joinsSmegClaim: boolean } | null;
  serviceAddress: { line: string; suburb: string };
  /** No longer asked on screen. */
  leadChannel: LeadChannel | null;
  partnerReference: string | null;
  payerReference: string | null;
  warranty: boolean;
  appliance: { type: string; brand: string | null; model: string | null; serialNumber: string | null; purchaseDate: string | null };
  reportedFault: string;
  faultCategory: string | null;
  /** What shows beside the status: "Waiting for fee", "In the workshop". */
  labels: string[];
  feeBeforeVisit: boolean;
  feePaidAt: number | null;
  /** Known before the Job closes when the visit report or the check already settled it. */
  closingReason: ClosingReason | null;
  /** Set only while the Job is closed. */
  closedOn: string | null;
  /** The Technician said parts are still needed and none has been ordered for them yet. */
  partsNeeded: boolean;
  /** Parts have been ordered and every one has arrived. */
  partsIn: boolean;
  /** Round-trip km added up across the Job's Visits, and how many Visits have no km yet. */
  travel: { totalKm: number; visitsMissingKm: number };
  createdAt: number;
  /** Copied from Bigin and still changed there, so it is read-only here (ADR 0016). */
  fromBigin: boolean;
  /** What Bigin says about a copied Job, also after it is worked on here. */
  bigin: { stage: string; serviceReport: string | null; note: string | null; parts: PartStatus | null } | null;
}

/** Sent to listeners after every status change. */
export interface JobTransition {
  jobId: string;
  from: string | null;
  to: string;
  closingReason: ClosingReason | null;
  at: number;
  byUserId: string;
}
export type JobTransitionListener = (t: JobTransition, ctx: { db: BusinessDb }) => Promise<void>;

class Invalid extends Error {}
const fail = (code: string): never => {
  throw new Invalid(code);
};

export const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
const upper = (v: unknown) => text(v)?.toUpperCase() ?? null;

export function isoDate(v: unknown): string | null {
  const s = text(v);
  if (s === null) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return fail("invalid_purchase_date");
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s ? s : fail("invalid_purchase_date");
}

/** The Technician still needs a part, or Bigin says so of a copied Job. Needs `job_bigin bi` in the query. */
const PARTS_NEEDED = `(EXISTS (SELECT 1 FROM visit_part vp JOIN visit v ON v.id = vp.visit_id WHERE v.job_id = j.id AND vp.kind = 'needed' AND vp.part_order_id IS NULL) OR bi.part_status IS 'Needed')`;

const JOB_SELECT = `
  SELECT j.*, cu.name AS customer_name, pa.name AS payer_name, pt.name AS partner_name, pt.shows_release_form, pt.joins_smeg_claim,
    bi.stage AS bigin_stage, bi.service_report, bi.note AS bigin_note, bi.part_status, (bi.job_id IS NOT NULL AND bi.here_at IS NULL) AS from_bigin,
    ${PARTS_NEEDED} AS parts_needed,
    (EXISTS (SELECT 1 FROM part_order o WHERE o.job_id = j.id) AND NOT EXISTS (SELECT 1 FROM part_order o WHERE o.job_id = j.id AND o.arrived_at IS NULL)) AS parts_in,
    (SELECT COALESCE(SUM(round_trip_km), 0) FROM visit WHERE job_id = j.id) AS travel_km,
    (SELECT COUNT(*) FROM visit WHERE job_id = j.id AND round_trip_km IS NULL) AS visits_missing_km
  FROM job j
  JOIN contact cu ON cu.id = j.customer_id
  JOIN contact pa ON pa.id = j.payer_id
  LEFT JOIN partner pt ON pt.id = j.partner_id
  LEFT JOIN job_bigin bi ON bi.job_id = j.id`;

/** The columns that `toState` reads. */
const STATE_COLUMNS = "j.status, j.warranty, pt.joins_smeg_claim, j.fee_before_visit, j.fee_paid_at, j.in_workshop, j.outcome";
type StateRow = { status: JobStatus; warranty: number; joins_smeg_claim: number | null; fee_before_visit: number; fee_paid_at: number | null; in_workshop: number; outcome: ClosingReason | null };
const toState = (r: StateRow): JobState => ({
  status: r.status, joinsClaim: r.warranty === 1 && r.joins_smeg_claim === 1, feeBeforeVisit: r.fee_before_visit === 1, feePaid: r.fee_paid_at !== null, inWorkshop: r.in_workshop === 1, reason: r.outcome,
});

type JobRow = Record<string, unknown> & StateRow & {
  id: string; number: number; customer_id: string; customer_name: string; payer_id: string; payer_name: string;
  partner_id: string | null; partner_name: string | null; shows_release_form: number | null; service_line: string; service_suburb: string; lead_channel: LeadChannel | null;
  partner_reference: string | null; payer_reference: string | null; appliance_type: string; brand: string | null;
  model: string | null; serial_number: string | null; purchase_date: string | null; reported_fault: string; fault_category: string | null;
  closed_on: string | null; parts_needed: number; parts_in: number; travel_km: number; visits_missing_km: number; created_at: number;
  from_bigin: number; bigin_stage: string | null; service_report: string | null; bigin_note: string | null; part_status: PartStatus | null;
};

const toJob = (r: JobRow): Job => ({
  id: r.id,
  number: r.number,
  status: r.status,
  customer: { id: r.customer_id, name: r.customer_name },
  payer: { id: r.payer_id, name: r.payer_name },
  partner: r.partner_id ? { id: r.partner_id, name: r.partner_name ?? "", showsReleaseForm: r.shows_release_form === 1, joinsSmegClaim: r.joins_smeg_claim === 1 } : null,
  serviceAddress: { line: r.service_line, suburb: r.service_suburb },
  leadChannel: r.lead_channel,
  partnerReference: r.partner_reference,
  payerReference: r.payer_reference,
  warranty: r.warranty === 1,
  appliance: { type: r.appliance_type, brand: r.brand, model: r.model, serialNumber: r.serial_number, purchaseDate: r.purchase_date },
  reportedFault: r.reported_fault,
  faultCategory: r.fault_category,
  labels: jobLabels(toState(r)),
  feeBeforeVisit: r.fee_before_visit === 1,
  feePaidAt: r.fee_paid_at,
  closingReason: r.outcome,
  closedOn: r.closed_on,
  partsNeeded: r.parts_needed === 1,
  partsIn: r.parts_in === 1,
  travel: { totalKm: Math.round(r.travel_km * 10) / 10, visitsMissingKm: r.visits_missing_km },
  createdAt: r.created_at,
  fromBigin: r.from_bigin === 1,
  bigin: r.bigin_stage === null ? null : { stage: r.bigin_stage, serviceReport: r.service_report, note: r.bigin_note, parts: r.part_status },
});

export async function loadJob(db: BusinessDb, id: string): Promise<Job | null> {
  const row = await db.prepare(`${JOB_SELECT} WHERE j.id = ? AND j.business_id = :business`).bind(id).first<JobRow>();
  return row ? toJob(row) : null;
}

export function jobRoutes() {
  const r = new Hono<AppContext>();
  r.use(requireRole("office"));
  r.onError((err, c) => (err instanceof Invalid ? c.json({ error: err.message }, 400) : Promise.reject(err)));

  r.post("/", async (c) => {
    const db = c.var.db;
    const b = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, any>;

    const contactExists = async (id: unknown) =>
      typeof id === "string" ? await db.prepare("SELECT id FROM contact WHERE id = ? AND business_id = :business").bind(id).first<{ id: string }>() : null;

    const customer = (await contactExists(b.customerId)) ?? fail("customer_not_found");
    const payer = b.payerId ? ((await contactExists(b.payerId)) ?? fail("payer_not_found")) : customer;

    const leadChannel = b.leadChannel == null ? null : LEAD_CHANNELS.includes(b.leadChannel) ? (b.leadChannel as LeadChannel) : fail("unknown_lead_channel");
    const partner = b.partnerId
      ? ((await db.prepare("SELECT id FROM partner WHERE id = ? AND active = 1 AND business_id = :business").bind(String(b.partnerId)).first<{ id: string }>()) ?? fail("partner_not_available"))
      : null;
    const partnerId = partner?.id ?? null;

    const line = text(b.serviceAddress?.line) ?? "";
    const suburb = text(b.serviceAddress?.suburb) ?? "";
    if (!line && !suburb) fail("service_address_required");

    const a = b.appliance ?? {};
    const typeIn = text(a.type) ?? fail("appliance_type_required");
    const type = (await canonicalPicklistValue(db, "appliance_type", typeIn!)) ?? fail("unknown_appliance_type");
    const brandIn = text(a.brand);
    const brand = brandIn ? ((await canonicalPicklistValue(db, "brand", brandIn)) ?? fail("unknown_brand")) : null;
    const faultIn = text(b.faultCategory);
    const faultCategory = faultIn ? ((await canonicalPicklistValue(db, "fault_category", faultIn)) ?? fail("unknown_fault_category")) : null;
    const reportedFault = text(b.reportedFault) ?? fail("reported_fault_required");
    const purchaseDate = isoDate(a.purchaseDate);

    const warranty = b.warranty === true;
    // The partner's rule decides whether it joins the monthly claim, so without one it would never be claimed.
    if (warranty && !partnerId) fail("warranty_partner_required");
    // Unless told otherwise, the client pays first: a partner job or a Warranty Job is booked straight away.
    const feeBeforeVisit = typeof b.feeBeforeVisit === "boolean" ? b.feeBeforeVisit : !warranty && partnerId === null;

    const id = crypto.randomUUID();
    const now = c.var.deps.clock.now();
    await db.batch([
      db
      .prepare(
        `INSERT INTO job (id, business_id, number, status, customer_id, payer_id, partner_id, service_line, service_suburb, lead_channel,
           partner_reference, payer_reference, warranty, appliance_type, brand, model, serial_number, purchase_date,
           reported_fault, fault_category, fee_before_visit, created_at, created_by)
         VALUES (?, :business, (SELECT COALESCE(MAX(number), 1000) + 1 FROM job WHERE business_id = :business), 'To book', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id, customer.id, payer.id, partnerId, line, suburb, leadChannel, text(b.partnerReference), text(b.payerReference),
        warranty ? 1 : 0, type, brand, upper(a.model), upper(a.serialNumber), purchaseDate, reportedFault, faultCategory,
        feeBeforeVisit ? 1 : 0, now, c.var.user.id,
      ),
      db.prepare("INSERT INTO job_event (id, job_id, at, by_user, from_status, to_status) VALUES (?, ?, ?, ?, NULL, 'To book')").bind(
        crypto.randomUUID(), id, now, c.var.user.id,
      ),
    ]);
    return c.json(await loadJob(db, id), 201);
  });

  r.get("/", async (c) => {
    const statuses = c.req.queries("status") ?? [];
    const open = c.req.query("open") === "true";
    const where = ["j.business_id = :business"];
    const binds: unknown[] = [];
    if (statuses.length) {
      where.push(`j.status IN (${statuses.map(() => "?").join(",")})`);
      binds.push(...statuses);
    }
    if (open) where.push("j.status != 'Closed'");
    const { results } = await c.var.db.prepare(
      `SELECT j.id, j.number, j.status, j.warranty, NULL AS joins_smeg_claim, j.fee_before_visit, j.fee_paid_at, j.in_workshop, j.outcome, j.appliance_type, j.reported_fault, j.service_suburb, j.created_at, cu.name AS customer_name,
              ${PARTS_NEEDED} AS parts_needed
       FROM job j JOIN contact cu ON cu.id = j.customer_id LEFT JOIN job_bigin bi ON bi.job_id = j.id
       WHERE ${where.join(" AND ")} ORDER BY j.number DESC LIMIT 200`,
    )
      .bind(...binds)
      .all<StateRow & { id: string; number: number; appliance_type: string; reported_fault: string; service_suburb: string; created_at: number; customer_name: string; parts_needed: number }>();
    return c.json(
      results.map((j) => ({
        id: j.id, number: j.number, status: j.status, labels: jobLabels(toState(j)), warranty: j.warranty === 1, applianceType: j.appliance_type,
        reportedFault: j.reported_fault, serviceSuburb: j.service_suburb, customerName: j.customer_name, partsNeeded: j.parts_needed === 1, createdAt: j.created_at,
      })),
    );
  });

  /** One Job, by its id or by its number ("AR9010"), as in the address of its page. */
  r.get("/:id", async (c) => {
    const number = parseJobRef(c.req.param("id"));
    const id = number === null ? c.req.param("id") : (await c.var.db.prepare("SELECT id FROM job WHERE number = ? AND business_id = :business").bind(number).first<{ id: string }>())?.id;
    const job = id ? await loadJob(c.var.db, id) : null;
    return job ? c.json(job) : c.json({ error: "not_found" }, 404);
  });

  /** Corrects where the repair is. With travel km switched on, Visits' km are worked out again (unless typed in). */
  r.patch("/:id/service-address", async (c) => {
    const db = c.var.db;
    const id = c.req.param("id");
    const current = await db.prepare("SELECT status, service_line, service_suburb FROM job WHERE id = ? AND business_id = :business").bind(id).first<{ status: string; service_line: string; service_suburb: string }>();
    if (!current) return c.json({ error: "not_found" }, 404);
    if (!isOpen(current.status)) return c.json({ error: "job_not_open" }, 400);
    const b = ((await c.req.json().catch(() => null)) ?? {}) as { line?: unknown; suburb?: unknown };
    const line = text(b.line) ?? "";
    const suburb = text(b.suburb) ?? "";
    if (!line && !suburb) return c.json({ error: "service_address_required" }, 400);
    if (line.length > 200 || suburb.length > 100) return c.json({ error: "service_address_too_long" }, 400);
    if (line === current.service_line && suburb === current.service_suburb) return c.json(await loadJob(db, id));

    await db.prepare("UPDATE job SET service_line = ?, service_suburb = ? WHERE id = ? AND business_id = :business").bind(line, suburb, id).run();
    await recordJobNote(c, id, "address", `Service address changed: ${joinAddress(current.service_line, current.service_suburb)} → ${joinAddress(line, suburb)}`);
    const queued = c.var.deps.features.travelKm ? await queueJobLookups(db, id, c.var.deps.clock.now()) : [];
    const body = await loadJob(db, id);
    await calculateAfterResponse(c, queued);
    return c.json(body);
  });

  const saved = async (c: Ctx, id: string, res: EventOutcome) =>
    res.ok ? c.json(await loadJob(c.var.db, id)) : c.json({ error: res.error }, res.error === "not_found" ? 404 : res.error === "conflict" ? 409 : 400);

  /** Ends the copy from Bigin for this one Job, so that it can be worked on here. There is no way back (ADR 0016). */
  r.post("/:id/work-here", async (c) => {
    const id = c.req.param("id");
    if (!(await loadJob(c.var.db, id))) return c.json({ error: "not_found" }, 404);
    const done = await c.var.db.prepare("UPDATE job_bigin SET here_at = ? WHERE job_id = ? AND here_at IS NULL AND business_id = :business").bind(c.var.deps.clock.now(), id).run();
    if (done.meta.changes > 0) await recordJobNote(c, id, "bigin", "Worked on here from now on. Changes in Bigin no longer reach this job");
    return c.json(await loadJob(c.var.db, id));
  });

  /** The Office moves a Job by hand, to any status. */
  r.post("/:id/transition", async (c) => {
    const b = ((await c.req.json().catch(() => null)) ?? {}) as { to?: unknown; reason?: unknown; note?: unknown };
    const id = c.req.param("id");
    return saved(c, id, await applyJobEvent(c, id, { type: "movedByHand", to: b.to, reason: b.reason }, text(b.note)));
  });

  /** Something the Office did that isn't saved anywhere else, such as sending the quote. The lifecycle says where the Job goes. */
  r.post("/:id/step", async (c) => {
    const b = ((await c.req.json().catch(() => null)) ?? {}) as { step?: unknown; reason?: unknown; note?: unknown };
    const id = c.req.param("id");
    const event = await officeStep(c.var.db, id, b.step, b.reason);
    if (!event) return c.json({ error: "unknown_step" }, 400);
    return saved(c, id, await applyJobEvent(c, id, event, text(b.note)));
  });

  r.get("/:id/timeline", async (c) => {
    const { results } = await c.var.db.prepare(
      `SELECT e.kind, e.at, u.name AS by_name, e.from_status, e.to_status, e.outcome, e.note
       FROM job_event e JOIN job j ON j.id = e.job_id JOIN app_user u ON u.id = e.by_user WHERE e.job_id = ? AND j.business_id = :business ORDER BY e.at, e.rowid`,
    )
      .bind(c.req.param("id"))
      .all<{ kind: string; at: number; by_name: string; from_status: string | null; to_status: string; outcome: string | null; note: string | null }>();
    if (results.length === 0 && !(await loadJob(c.var.db, c.req.param("id")))) return c.json({ error: "not_found" }, 404);
    return c.json(
      results.map((e) =>
        e.kind === "status"
          ? { kind: e.kind, at: e.at, by: e.by_name, from: e.from_status, to: e.to_status, closingReason: e.outcome, note: e.note }
          : { kind: e.kind, at: e.at, by: e.by_name, from: null, to: null, closingReason: null, note: e.note },
      ),
    );
  });

  return r;
}

/** What a Job or Visit is asked through: `job` by the Job's own id, `visit` and `part_order` by one of theirs. */
type Through = "job" | "visit" | "part_order";
/**
 * Refuses any change to a Job that is still copied from Bigin, whichever route asks for it (ADR 0016).
 * It goes before the routes, so that a new one is covered without anybody thinking of it.
 */
export const unlessFromBigin = (through: Through): import("hono").MiddlewareHandler<AppContext> => async (c, next) => {
  if (c.req.method === "GET" || ALLOWED_ON_COPIES.some((end) => c.req.path.endsWith(end))) return next();
  const column = through === "job" ? "id" : "job_id";
  const copied = await c.var.db
    .prepare(`SELECT 1 FROM job_bigin WHERE here_at IS NULL AND job_id = (SELECT ${column} FROM ${through} WHERE id = ? AND business_id = :business) AND business_id = :business`)
    .bind(c.req.param("id"))
    .first();
  return copied ? c.json({ error: "change_in_bigin" }, 409) : next();
};
/** Messages to the client will go here too (#42). */
const ALLOWED_ON_COPIES = ["/work-here"];

/** Jobs a Contact appears on, newest first, with the role(s) they play. */
export async function jobsForContact(db: BusinessDb, contactId: string) {
  const { results } = await db
    .prepare(
      `SELECT id, number, status, created_at, appliance_type, reported_fault, customer_id, payer_id FROM job
       WHERE business_id = :business AND (customer_id = ?1 OR payer_id = ?1) ORDER BY number DESC LIMIT 100`,
    )
    .bind(contactId)
    .all<{ id: string; number: number; status: string; created_at: number; appliance_type: string; reported_fault: string; customer_id: string; payer_id: string }>();
  return results.map((j) => ({
    id: j.id,
    number: j.number,
    status: j.status,
    createdAt: j.created_at,
    applianceType: j.appliance_type,
    reportedFault: j.reported_fault,
    roles: [j.customer_id === contactId && "Customer", j.payer_id === contactId && "Payer"].filter(
      (x): x is string => Boolean(x),
    ),
  }));
}

export type Ctx = import("hono").Context<AppContext>;
export type EventOutcome =
  | { ok: true }
  | { ok: false; error: "not_found" | "move_not_allowed" | "reason_required" | "conflict" | "serial_and_purchase_date_required" };

async function officeStep(db: BusinessDb, jobId: string, step: unknown, reason: unknown): Promise<JobEvent | null> {
  switch (step) {
    case "feePaid":
    case "feeNotPaid":
    case "takenToWorkshop":
    case "workshopDone":
    case "quoteSent":
    case "claimed":
      return { type: step };
    case "checked":
      return { type: step, reason };
    case "approved": {
      const waiting = await db
        .prepare(
          `SELECT EXISTS (SELECT 1 FROM visit_part vp JOIN visit v ON v.id = vp.visit_id WHERE v.job_id = ?1 AND v.business_id = :business AND vp.kind = 'needed' AND vp.part_order_id IS NULL)
             OR EXISTS (SELECT 1 FROM part_order WHERE job_id = ?1 AND business_id = :business AND arrived_at IS NULL)
             OR EXISTS (SELECT 1 FROM job_bigin WHERE job_id = ?1 AND business_id = :business AND part_status IS NOT NULL) AS parts`,
        )
        .bind(jobId)
        .first<{ parts: number }>();
      return { type: step, partsToOrder: waiting?.parts === 1 };
    }
    default:
      return null;
  }
}

/** How each event reads on the timeline. A booked Visit writes its own line. */
function describeEvent(event: JobEvent): string | null {
  switch (event.type) {
    case "feePaid": return "Fee marked as paid";
    case "feeNotPaid": return "Fee marked as not paid";
    case "visitBooked": return null;
    case "visitSaved": return `Visit report: ${event.result.toLowerCase()}`;
    case "takenToWorkshop": return "Taken to the workshop";
    case "workshopDone": return "Workshop repair done";
    case "quoteSent": return "Quote sent";
    case "approved": return "Quote approved";
    case "partsOrdered": return "Parts ordered";
    case "partsArrived": return "All parts are in";
    case "partsMissing": return "A part is outstanding again";
    case "checked": return "Report checked";
    case "claimed": return "In the monthly claim";
    case "movedByHand": return "Moved by hand";
  }
}

/** The one place a Job's status and labels change: asks the lifecycle, saves the answer, records it on the timeline, and notifies listeners. */
export async function applyJobEvent(c: Ctx, id: string, event: JobEvent, note: string | null = null, tries = 3): Promise<EventOutcome> {
  const db = c.var.db;
  const row = await db
    .prepare(`SELECT ${STATE_COLUMNS}, j.closed_on, j.serial_number, j.purchase_date FROM job j LEFT JOIN partner pt ON pt.id = j.partner_id WHERE j.id = ? AND j.business_id = :business`)
    .bind(id)
    .first<StateRow & { closed_on: string | null; serial_number: string | null; purchase_date: string | null }>();
  if (!row) return { ok: false, error: "not_found" };
  const was = toState(row);
  const res = applyEvent(was, event);
  if (!res.ok) return res;
  const next = res.job;
  const moved = next.status !== was.status;
  // SMEG rejects a claim without these, so a Warranty Job can't wait for the claim without them.
  // Only the warranty section can fill them in later, so don't ask for them while it is off.
  if (c.var.deps.features.warranty && moved && next.status === "To submit to SMEG" && (!row.serial_number || !row.purchase_date)) return { ok: false, error: "serial_and_purchase_date_required" };
  if (!moved && (Object.keys(next) as (keyof JobState)[]).every((k) => next[k] === was[k])) return { ok: true };

  const now = c.var.deps.clock.now();
  const closed = !isOpen(next.status);
  const line = [describeEvent(event), note].filter(Boolean).join(". ") || null;
  // Guard on what was read, so two people moving the same Job at once can't both win.
  const [update] = await db.batch([
    db
      .prepare(
        `UPDATE job SET status = ?, outcome = ?, closed_on = ?, in_workshop = ?, fee_paid_at = ?
         WHERE id = ? AND status = ? AND in_workshop = ? AND fee_paid_at IS ? AND business_id = :business`,
      )
      .bind(
        next.status, next.reason, closed ? (moved ? capeTownDate(now) : row.closed_on) : null, next.inWorkshop ? 1 : 0, next.feePaid ? (row.fee_paid_at ?? now) : null,
        id, row.status, row.in_workshop, row.fee_paid_at,
      ),
    db
      .prepare(
        `INSERT INTO job_event (id, job_id, at, by_user, kind, from_status, to_status, outcome, note)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE changes() > 0`,
      )
      .bind(crypto.randomUUID(), id, now, c.var.user.id, moved ? "status" : "step", was.status, next.status, moved && closed ? next.reason : null, line),
  ]);
  if ((update?.meta.changes ?? 0) === 0) {
    // Somebody else changed the Job in between. A hand move was meant for the status they saw; anything else still happened, so ask again.
    if (event.type === "movedByHand" || tries <= 1) return { ok: false, error: "conflict" };
    return applyJobEvent(c, id, event, note, tries - 1);
  }

  if (moved) {
    const transition: JobTransition = { jobId: id, from: was.status, to: next.status, closingReason: closed ? next.reason : null, at: now, byUserId: c.var.user.id };
    for (const listener of c.var.jobListeners) await listener(transition, { db });
  }
  return { ok: true };
}

/** Adds a non-status entry (e.g. a Visit change) to a Job's timeline. */
export async function recordJobNote(c: Ctx, jobId: string, kind: string, note: string) {
  await c.var.db.prepare(
    "INSERT INTO job_event (id, job_id, at, by_user, from_status, to_status, note, kind) SELECT ?, ?, ?, ?, status, status, ?, ? FROM job WHERE id = ? AND business_id = :business",
  )
    .bind(crypto.randomUUID(), jobId, c.var.deps.clock.now(), c.var.user.id, note, kind, jobId)
    .run();
}
