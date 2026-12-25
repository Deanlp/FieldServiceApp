import { Hono } from "hono";
import { checkTransition, isFinal, nextStatuses } from "../domain/job-lifecycle";
import type { AppContext } from "./app";
import { requireRole } from "./auth";
import type { BusinessDb } from "./business";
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
  partner: ContactSummary | null;
  serviceAddress: { line: string; suburb: string };
  leadChannel: LeadChannel;
  partnerReference: string | null;
  payerReference: string | null;
  warranty: boolean;
  appliance: { type: string; brand: string | null; model: string | null; serialNumber: string | null; purchaseDate: string | null };
  reportedFault: string;
  faultCategory: string | null;
  outcome: string | null;
  nextStatuses: string[];
  /** The Technician said parts are still needed and none has been ordered for them yet. */
  partsNeeded: boolean;
  /** Parts have been ordered and every one has arrived. */
  partsIn: boolean;
  /** Round-trip km added up across the Job's Visits, and how many Visits have no km yet. */
  travel: { totalKm: number; visitsMissingKm: number };
  createdAt: number;
}

/** Sent to listeners after every status change. */
export interface JobTransition {
  jobId: string;
  from: string | null;
  to: string;
  outcome: string | null;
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

const JOB_SELECT = `
  SELECT j.*, cu.name AS customer_name, pa.name AS payer_name, pt.name AS partner_name,
    EXISTS (SELECT 1 FROM visit_part vp JOIN visit v ON v.id = vp.visit_id WHERE v.job_id = j.id AND vp.kind = 'needed' AND vp.part_order_id IS NULL) AS parts_needed,
    (EXISTS (SELECT 1 FROM part_order o WHERE o.job_id = j.id) AND NOT EXISTS (SELECT 1 FROM part_order o WHERE o.job_id = j.id AND o.arrived_at IS NULL)) AS parts_in,
    (SELECT COALESCE(SUM(round_trip_km), 0) FROM visit WHERE job_id = j.id) AS travel_km,
    (SELECT COUNT(*) FROM visit WHERE job_id = j.id AND round_trip_km IS NULL) AS visits_missing_km
  FROM job j
  JOIN contact cu ON cu.id = j.customer_id
  JOIN contact pa ON pa.id = j.payer_id
  LEFT JOIN contact pt ON pt.id = j.partner_id`;

type JobRow = Record<string, unknown> & {
  id: string; number: number; status: string; customer_id: string; customer_name: string; payer_id: string; payer_name: string;
  partner_id: string | null; partner_name: string | null; service_line: string; service_suburb: string; lead_channel: LeadChannel;
  partner_reference: string | null; payer_reference: string | null; warranty: number; appliance_type: string; brand: string | null;
  model: string | null; serial_number: string | null; purchase_date: string | null; reported_fault: string; fault_category: string | null;
  outcome: string | null; parts_needed: number; parts_in: number; travel_km: number; visits_missing_km: number; created_at: number;
};

const toJob = (r: JobRow): Job => ({
  id: r.id,
  number: r.number,
  status: r.status,
  customer: { id: r.customer_id, name: r.customer_name },
  payer: { id: r.payer_id, name: r.payer_name },
  partner: r.partner_id ? { id: r.partner_id, name: r.partner_name ?? "" } : null,
  serviceAddress: { line: r.service_line, suburb: r.service_suburb },
  leadChannel: r.lead_channel,
  partnerReference: r.partner_reference,
  payerReference: r.payer_reference,
  warranty: r.warranty === 1,
  appliance: { type: r.appliance_type, brand: r.brand, model: r.model, serialNumber: r.serial_number, purchaseDate: r.purchase_date },
  reportedFault: r.reported_fault,
  faultCategory: r.fault_category,
  outcome: r.outcome,
  nextStatuses: nextStatuses(r.status, r.warranty === 1),
  partsNeeded: r.parts_needed === 1,
  partsIn: r.parts_in === 1,
  travel: { totalKm: Math.round(r.travel_km * 10) / 10, visitsMissingKm: r.visits_missing_km },
  createdAt: r.created_at,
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
      typeof id === "string" ? await db.prepare("SELECT id, is_partner FROM contact WHERE id = ? AND business_id = :business").bind(id).first<{ id: string; is_partner: number }>() : null;

    const customer = (await contactExists(b.customerId)) ?? fail("customer_not_found");
    const payer = b.payerId ? ((await contactExists(b.payerId)) ?? fail("payer_not_found")) : customer;

    const leadChannel = LEAD_CHANNELS.includes(b.leadChannel) ? (b.leadChannel as LeadChannel) : fail("lead_channel_required");
    let partnerId: string | null = null;
    if (leadChannel === "Partner") {
      const partner = await contactExists(b.partnerId);
      if (!partner || partner.is_partner !== 1) fail("partner_required");
      partnerId = partner!.id;
    }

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

    const id = crypto.randomUUID();
    const now = c.var.deps.clock.now();
    await db.batch([
      db
      .prepare(
        `INSERT INTO job (id, business_id, number, status, customer_id, payer_id, partner_id, service_line, service_suburb, lead_channel,
           partner_reference, payer_reference, warranty, appliance_type, brand, model, serial_number, purchase_date,
           reported_fault, fault_category, created_at, created_by)
         VALUES (?, :business, (SELECT COALESCE(MAX(number), 1000) + 1 FROM job WHERE business_id = :business), 'New', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id, customer.id, payer.id, partnerId, line, suburb, leadChannel, text(b.partnerReference), text(b.payerReference),
        b.warranty === true ? 1 : 0, type, brand, upper(a.model), upper(a.serialNumber), purchaseDate, reportedFault, faultCategory,
        now, c.var.user.id,
      ),
      db.prepare("INSERT INTO job_event (id, job_id, at, by_user, from_status, to_status) VALUES (?, ?, ?, ?, NULL, 'New')").bind(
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
    if (open) where.push("j.status NOT IN ('Closed', 'Cancelled')");
    const { results } = await c.var.db.prepare(
      `SELECT j.id, j.number, j.status, j.warranty, j.appliance_type, j.reported_fault, j.service_suburb, j.created_at, cu.name AS customer_name,
              EXISTS (SELECT 1 FROM visit_part vp JOIN visit v ON v.id = vp.visit_id WHERE v.job_id = j.id AND vp.kind = 'needed' AND vp.part_order_id IS NULL) AS parts_needed
       FROM job j JOIN contact cu ON cu.id = j.customer_id
       WHERE ${where.join(" AND ")} ORDER BY j.number DESC LIMIT 200`,
    )
      .bind(...binds)
      .all<{ id: string; number: number; status: string; warranty: number; appliance_type: string; reported_fault: string; service_suburb: string; created_at: number; customer_name: string; parts_needed: number }>();
    return c.json(
      results.map((j) => ({
        id: j.id, number: j.number, status: j.status, warranty: j.warranty === 1, applianceType: j.appliance_type,
        reportedFault: j.reported_fault, serviceSuburb: j.service_suburb, customerName: j.customer_name, partsNeeded: j.parts_needed === 1, createdAt: j.created_at,
      })),
    );
  });

  r.get("/:id", async (c) => {
    const job = await loadJob(c.var.db, c.req.param("id"));
    return job ? c.json(job) : c.json({ error: "not_found" }, 404);
  });

  /** Corrects where the repair is. With travel km switched on, Visits' km are worked out again (unless typed in, or the Job is claimed). */
  r.patch("/:id/service-address", async (c) => {
    const db = c.var.db;
    const id = c.req.param("id");
    const current = await db.prepare("SELECT status, service_line, service_suburb FROM job WHERE id = ? AND business_id = :business").bind(id).first<{ status: string; service_line: string; service_suburb: string }>();
    if (!current) return c.json({ error: "not_found" }, 404);
    if (current.status === "Closed" || current.status === "Cancelled") return c.json({ error: "job_not_open" }, 400);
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

  r.post("/:id/transition", async (c) => {
    const b = ((await c.req.json().catch(() => null)) ?? {}) as { to?: unknown; outcome?: unknown; note?: unknown };
    const res = await transitionJob(c, c.req.param("id"), typeof b.to === "string" ? b.to : "", { outcome: b.outcome, note: text(b.note) });
    if (!res.ok) return c.json({ error: res.error }, res.error === "not_found" ? 404 : res.error === "conflict" ? 409 : 400);
    return c.json(await loadJob(c.var.db, c.req.param("id")));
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
          ? { kind: e.kind, at: e.at, by: e.by_name, from: e.from_status, to: e.to_status, outcome: e.outcome, note: e.note }
          : { kind: e.kind, at: e.at, by: e.by_name, from: null, to: null, outcome: null, note: e.note },
      ),
    );
  });

  return r;
}

/** Jobs a Contact appears on, newest first, with the role(s) they play. */
export async function jobsForContact(db: BusinessDb, contactId: string) {
  const { results } = await db
    .prepare(
      `SELECT id, number, status, created_at, appliance_type, reported_fault, customer_id, payer_id, partner_id FROM job
       WHERE business_id = :business AND (customer_id = ?1 OR payer_id = ?1 OR partner_id = ?1) ORDER BY number DESC LIMIT 100`,
    )
    .bind(contactId)
    .all<{ id: string; number: number; status: string; created_at: number; appliance_type: string; reported_fault: string; customer_id: string; payer_id: string; partner_id: string | null }>();
  return results.map((j) => ({
    id: j.id,
    number: j.number,
    status: j.status,
    createdAt: j.created_at,
    applianceType: j.appliance_type,
    reportedFault: j.reported_fault,
    roles: [j.customer_id === contactId && "Customer", j.payer_id === contactId && "Payer", j.partner_id === contactId && "Partner"].filter(
      (x): x is string => Boolean(x),
    ),
  }));
}

export type Ctx = import("hono").Context<AppContext>;
export type TransitionResult =
  | { ok: true }
  | { ok: false; error: "not_found" | "transition_not_allowed" | "outcome_required" | "conflict" | "serial_and_purchase_date_required" };

/** The one place a Job's status changes: checks the move, records it on the timeline, and notifies listeners. */
export async function transitionJob(c: Ctx, id: string, to: string, extra: { outcome?: unknown; note?: string | null } = {}): Promise<TransitionResult> {
  const db = c.var.db;
  const current = await db
    .prepare("SELECT status, warranty, serial_number, purchase_date FROM job WHERE id = ? AND business_id = :business")
    .bind(id)
    .first<{ status: string; warranty: number; serial_number: string | null; purchase_date: string | null }>();
  if (!current) return { ok: false, error: "not_found" };
  const check = checkTransition(current.status, to, current.warranty === 1, extra.outcome);
  if (!check.ok) return check;
  // SMEG rejects a claim without these, so a Warranty Job can't be ready to claim without them.
  // Only the warranty section can fill them in later, so don't ask for them while it is off.
  if (c.var.deps.features.warranty && to === "Ready to claim" && (!current.serial_number || !current.purchase_date)) return { ok: false, error: "serial_and_purchase_date_required" };

  const now = c.var.deps.clock.now();
  // Guard on the current status so two people moving the same Job at once can't both win.
  const [update] = await db.batch([
    db.prepare("UPDATE job SET status = ?, outcome = ? WHERE id = ? AND status = ? AND business_id = :business").bind(to, isFinal(to) ? check.outcome : null, id, current.status),
    db
      .prepare(
        `INSERT INTO job_event (id, job_id, at, by_user, from_status, to_status, outcome, note)
         SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE changes() > 0`,
      )
      .bind(crypto.randomUUID(), id, now, c.var.user.id, current.status, to, check.outcome, extra.note ?? null),
  ]);
  if ((update?.meta.changes ?? 0) === 0) return { ok: false, error: "conflict" };

  const transition: JobTransition = { jobId: id, from: current.status, to, outcome: check.outcome, at: now, byUserId: c.var.user.id };
  for (const listener of c.var.jobListeners) await listener(transition, { db });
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
