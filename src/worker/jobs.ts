import { Hono } from "hono";
import { applyEvent, isOpen, JOB_STATUSES, jobLabels, waitsForFee, type ClosingReason, type JobEvent, type JobState, type JobStatus } from "../domain/job-lifecycle";
import { FIRST_OWN_NUMBER, parseJobRef } from "../domain/job-number";
import { nextLine } from "../domain/next-line";
import { searchDigits } from "../domain/phone";
import { allHere } from "../domain/part-status";
import type { AppContext } from "./app";
import { requireRole } from "./auth";
import type { BusinessDb } from "./business";
import { capeTownDate } from "./my";
import { canonicalPicklistValue } from "./picklists";
import { movedTo, PART_COUNTS, readCounts } from "./part-moves";
import { TECHNICIAN_NAME } from "./sql";
import { takeOffLaterDays } from "./visits";
import { calculateAfterResponse, joinAddress, queueJobLookups } from "./travel";

export const LEAD_CHANNELS = ["Partner", "Website", "Google", "Repeat", "Word of mouth", "Other"] as const;
export type LeadChannel = (typeof LEAD_CHANNELS)[number];

interface ContactSummary {
  id: string;
  name: string;
  /** The first of their numbers. */
  phone: string | null;
  company: string | null;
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
  /** Who looks after it, also without a Visit. */
  assignedTo: { id: string; name: string } | null;
  /** What the Technician needs to get in. Gone for good when the Job closes. */
  gateCode: string | null;
  /** No longer asked on screen. */
  leadChannel: LeadChannel | null;
  partnerReference: string | null;
  payerReference: string | null;
  warranty: boolean;
  appliance: { type: string; brand: string | null; model: string | null; serialNumber: string | null; purchaseDate: string | null };
  reportedFault: string;
  faultCategory: string | null;
  /** What shows beside the status: "Waiting for fee", "In the workshop", "Look at the report". */
  labels: string[];
  /** Why the Office should look at it: a report came in for a Visit that it had changed meanwhile. */
  lookAt: string | null;
  /** What happens next, in one line. */
  next: string;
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
  bigin: { stage: string; serviceReport: string | null; note: string | null } | null;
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
export const upper = (v: unknown) => text(v)?.toUpperCase() ?? null;

export function isoDate(v: unknown): string | null {
  const s = text(v);
  if (s === null) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return fail("invalid_purchase_date");
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s ? s : fail("invalid_purchase_date");
}

const PHONE_OF = (contact: string) => `(SELECT COALESCE(e164, as_typed) FROM contact_phone WHERE contact_id = ${contact} ORDER BY position LIMIT 1)`;
const COMPANY_OF = (contact: string) => `(SELECT o.name FROM contact_company l JOIN contact o ON o.id = l.company_id WHERE l.contact_id = ${contact})`;

const VISIT_PLANNED = "EXISTS (SELECT 1 FROM visit WHERE job_id = j.id AND status = 'Planned') AS visit_planned";

const JOB_SELECT = `
  SELECT j.*, cu.name AS customer_name, pa.name AS payer_name, pt.name AS partner_name, pt.shows_release_form, pt.joins_smeg_claim,
    ja.user_id AS assigned_id, au.name AS assigned_name,
    ${PHONE_OF("j.customer_id")} AS customer_phone, ${COMPANY_OF("j.customer_id")} AS customer_company, ${PHONE_OF("j.payer_id")} AS payer_phone, ${COMPANY_OF("j.payer_id")} AS payer_company,
    bi.stage AS bigin_stage, bi.service_report, bi.note AS bigin_note, (bi.job_id IS NOT NULL AND bi.here_at IS NULL) AS from_bigin,
    ${PART_COUNTS("j.id")} AS parts,
    (SELECT json_object('date', v.date, 'technician', ${TECHNICIAN_NAME}) FROM visit v JOIN app_user u ON u.id = v.technician_id
      WHERE v.job_id = j.id AND v.status != 'Done' ORDER BY v.date, v.position LIMIT 1) AS next_visit,
    ${VISIT_PLANNED},
    EXISTS (SELECT 1 FROM visit WHERE job_id = j.id AND status = 'Done') AS visited,
    (SELECT COALESCE(SUM(round_trip_km), 0) FROM visit WHERE job_id = j.id) AS travel_km,
    (SELECT COUNT(*) FROM visit WHERE job_id = j.id AND round_trip_km IS NULL) AS visits_missing_km
  FROM job j
  JOIN contact cu ON cu.id = j.customer_id
  JOIN contact pa ON pa.id = j.payer_id
  LEFT JOIN partner pt ON pt.id = j.partner_id
  LEFT JOIN job_assigned ja ON ja.job_id = j.id
  LEFT JOIN app_user au ON au.id = ja.user_id
  LEFT JOIN job_bigin bi ON bi.job_id = j.id`;

/** The columns that `toState` reads. */
const STATE_COLUMNS = `j.status, j.warranty, pt.joins_smeg_claim, j.fee_before_visit, j.fee_paid_at, j.in_workshop, j.outcome, ${VISIT_PLANNED}`;
type StateRow = { status: JobStatus; warranty: number; joins_smeg_claim: number | null; fee_before_visit: number; fee_paid_at: number | null; in_workshop: number; outcome: ClosingReason | null; visit_planned: number };
const toState = (r: StateRow): JobState => ({
  status: r.status, joinsClaim: r.warranty === 1 && r.joins_smeg_claim === 1, feeBeforeVisit: r.fee_before_visit === 1, feePaid: r.fee_paid_at !== null, inWorkshop: r.in_workshop === 1, visitPlanned: r.visit_planned === 1, reason: r.outcome,
});

type JobRow = Record<string, unknown> & StateRow & {
  id: string; number: number; customer_id: string; customer_name: string; payer_id: string; payer_name: string;
  assigned_id: string | null; assigned_name: string | null; partner_id: string | null; partner_name: string | null; shows_release_form: number | null; service_line: string; service_suburb: string; lead_channel: LeadChannel | null;
  partner_reference: string | null; payer_reference: string | null; appliance_type: string; brand: string | null;
  model: string | null; serial_number: string | null; purchase_date: string | null; reported_fault: string; fault_category: string | null;
  customer_phone: string | null; customer_company: string | null; payer_phone: string | null; payer_company: string | null; gate_code: string | null; look_at: string | null;
  closed_on: string | null; parts: string; next_visit: string | null; visited: number; travel_km: number; visits_missing_km: number; created_at: number;
  from_bigin: number; bigin_stage: string | null; service_report: string | null; bigin_note: string | null;
};

const toJob = (r: JobRow, today: string): Job => ({
  id: r.id,
  number: r.number,
  status: r.status,
  customer: { id: r.customer_id, name: r.customer_name, phone: r.customer_phone, company: r.customer_company },
  payer: { id: r.payer_id, name: r.payer_name, phone: r.payer_phone, company: r.payer_company },
  partner: r.partner_id ? { id: r.partner_id, name: r.partner_name ?? "", showsReleaseForm: r.shows_release_form === 1, joinsSmegClaim: r.joins_smeg_claim === 1 } : null,
  serviceAddress: { line: r.service_line, suburb: r.service_suburb },
  assignedTo: r.assigned_id ? { id: r.assigned_id, name: r.assigned_name ?? "" } : null,
  gateCode: r.gate_code,
  leadChannel: r.lead_channel,
  partnerReference: r.partner_reference,
  payerReference: r.payer_reference,
  warranty: r.warranty === 1,
  appliance: { type: r.appliance_type, brand: r.brand, model: r.model, serialNumber: r.serial_number, purchaseDate: r.purchase_date },
  reportedFault: r.reported_fault,
  faultCategory: r.fault_category,
  labels: [...jobLabels(toState(r)), ...(r.look_at === null ? [] : ["Look at the report"])],
  lookAt: r.look_at,
  next: nextLine(
    {
      status: r.status, waitsForFee: waitsForFee(toState(r)), inWorkshop: r.in_workshop === 1, visit: r.next_visit ? JSON.parse(r.next_visit) : null, visited: r.visited === 1,
      parts: readCounts(r.parts),
      partner: r.fee_before_visit === 1 ? null : r.partner_name, reason: r.outcome, closedOn: r.closed_on,
    },
    today,
  ),
  feeBeforeVisit: r.fee_before_visit === 1,
  feePaidAt: r.fee_paid_at,
  closingReason: r.outcome,
  closedOn: r.closed_on,
  partsNeeded: readCounts(r.parts).needed > 0,
  partsIn: allHere(readCounts(r.parts)),
  travel: { totalKm: Math.round(r.travel_km * 10) / 10, visitsMissingKm: r.visits_missing_km },
  createdAt: r.created_at,
  fromBigin: r.from_bigin === 1,
  bigin: r.bigin_stage === null ? null : { stage: r.bigin_stage, serviceReport: r.service_report, note: r.bigin_note },
});

export async function loadJob(c: Ctx, id: string): Promise<Job | null> {
  const row = await c.var.db.prepare(`${JOB_SELECT} WHERE j.id = ? AND j.business_id = :business`).bind(id).first<JobRow>();
  return row ? toJob(row, capeTownDate(c.var.deps.clock.now())) : null;
}

/** The id of the Job that an address names, by its id or by its number ("AR9010"). Null when this business has no such Job. */
export async function jobIdOf(db: BusinessDb, address: string): Promise<string | null> {
  const number = parseJobRef(address);
  const row = await db.prepare(`SELECT id FROM job WHERE ${number === null ? "id" : "number"} = ? AND business_id = :business`).bind(number ?? address).first<{ id: string }>();
  return row?.id ?? null;
}

/** What the Office fills in about a Job: the columns to save, and how each reads in the history. */
interface Details {
  columns: Record<string, string | number | null>;
  words: Partial<Record<Word, string | null>>;
}
const WORDS = [
  "Problem", "Fault category", "At the address", "Address", "Gate code", "Billing contact", "Billing contact's number", "Partner", "Partner number", "Warranty job", "Client pays before the visit",
  "Appliance", "Make", "Model", "Serial number", "Bought",
] as const;
type Word = (typeof WORDS)[number];
const yesNo = (v: boolean) => (v ? "yes" : "no");

/** Checks what was filled in. Only what is asked for is read, so that a new Job and a change to one follow the same rules. */
async function readDetails(db: BusinessDb, b: Record<string, any>, now: Job | null): Promise<Details> {
  const columns: Details["columns"] = {};
  const words: Details["words"] = {};
  const set = (column: string, value: string | number | null, word?: Word, reads: string | null = value as string | null) => {
    columns[column] = value;
    if (word) words[word] = reads;
  };
  const short = (v: unknown, most = 100) => {
    const s = text(v);
    return s !== null && s.length > most ? fail("too_long") : s;
  };
  const listed = async (list: Parameters<typeof canonicalPicklistValue>[1], v: unknown, was: string | null | undefined, error: string) => {
    const s = short(v);
    return s === null || s === was ? s : ((await canonicalPicklistValue(db, list, s)) ?? fail(error));
  };
  const contact = async (id: unknown, error: string) =>
    (typeof id === "string" ? await db.prepare("SELECT id, name FROM contact WHERE id = ? AND business_id = :business").bind(id).first<{ id: string; name: string }>() : null) ?? fail(error)!;

  if ("customerId" in b) {
    const c = await contact(b.customerId, "customer_not_found");
    set("customer_id", c.id, "At the address", c.name);
  }
  if (b.payerId) {
    const c = await contact(b.payerId, "payer_not_found");
    set("payer_id", c.id, "Billing contact", c.name);
  }
  let partner: { id: string; name: string; joinsSmegClaim: boolean | number } | null = now?.partner ?? null;
  if ("payerReference" in b) set("payer_reference", short(b.payerReference), "Billing contact's number");
  if ("partnerId" in b) {
    const id = text(b.partnerId);
    // A partner that was switched off since stays on the Jobs it has.
    partner = id === null ? null : id === now?.partner?.id ? now.partner
      : ((await db.prepare("SELECT id, name, joins_smeg_claim AS joinsSmegClaim FROM partner WHERE id = ? AND active = 1 AND business_id = :business").bind(id).first<{ id: string; name: string; joinsSmegClaim: number }>()) ?? fail("partner_not_available")!);
    set("partner_id", partner?.id ?? null, "Partner", partner?.name ?? null);
  }
  if ("partnerReference" in b) set("partner_reference", short(b.partnerReference), "Partner number");
  if ("serviceAddress" in b) {
    const line = text(b.serviceAddress?.line) ?? "";
    const suburb = text(b.serviceAddress?.suburb) ?? "";
    if (!line && !suburb) fail("service_address_required");
    if (line.length > 200 || suburb.length > 100) fail("too_long");
    set("service_line", line);
    set("service_suburb", suburb, "Address", joinAddress(line, suburb));
  }
  if ("gateCode" in b) set("gate_code", short(b.gateCode), "Gate code");

  const a = b.appliance ?? {};
  if ("type" in a) set("appliance_type", (await listed("appliance_type", a.type, now?.appliance.type, "unknown_appliance_type")) ?? fail("appliance_type_required")!, "Appliance");
  if ("brand" in a) set("brand", await listed("brand", a.brand, now?.appliance.brand, "unknown_brand"), "Make");
  if ("model" in a) set("model", upper(short(a.model)), "Model");
  if ("serialNumber" in a) set("serial_number", upper(short(a.serialNumber)), "Serial number");
  if ("purchaseDate" in a) set("purchase_date", isoDate(a.purchaseDate), "Bought");
  if ("reportedFault" in b) set("reported_fault", short(b.reportedFault, 5000) ?? fail("reported_fault_required")!, "Problem");
  if ("faultCategory" in b) set("fault_category", await listed("fault_category", b.faultCategory, now?.faultCategory, "unknown_fault_category"), "Fault category");

  if (typeof b.warranty === "boolean") set("warranty", b.warranty ? 1 : 0, "Warranty job", yesNo(b.warranty));
  if (typeof b.feeBeforeVisit === "boolean") set("fee_before_visit", b.feeBeforeVisit ? 1 : 0, "Client pays before the visit", yesNo(b.feeBeforeVisit));
  // A Warranty Job waits for the monthly claim, so it needs a partner that joins it. One whose partner stopped joining since stays as it is.
  const newWarranty = columns.warranty === 1 && !now?.warranty;
  const newPartner = columns.partner_id !== undefined && columns.partner_id !== (now?.partner?.id ?? null);
  if ((columns.warranty ?? (now?.warranty ? 1 : 0)) === 1 && (!partner || ((newWarranty || newPartner) && !partner.joinsSmegClaim))) fail("warranty_partner_required");
  return { columns, words };
}

/** The Job as `readDetails` words it. */
const inWords = (job: Job): Record<Word, string | null> => ({
  Problem: job.reportedFault,
  "Fault category": job.faultCategory,
  "At the address": job.customer.name,
  Address: joinAddress(job.serviceAddress.line, job.serviceAddress.suburb),
  "Gate code": job.gateCode,
  "Billing contact": job.payer.name,
  "Billing contact's number": job.payerReference,
  Partner: job.partner?.name ?? null,
  "Partner number": job.partnerReference,
  "Warranty job": yesNo(job.warranty),
  "Client pays before the visit": yesNo(job.feeBeforeVisit),
  Appliance: job.appliance.type,
  Make: job.appliance.brand,
  Model: job.appliance.model,
  "Serial number": job.appliance.serialNumber,
  Bought: job.appliance.purchaseDate,
});

/** What a change says in the history, a line for each. The gate code itself never goes in it. */
function changesInWords(job: Job, after: Details["words"]): string[] {
  const before = inWords(job);
  return WORDS.filter((w) => w in after && after[w] !== before[w]).map((w) =>
    w === "Gate code" ? `Gate code ${after[w] === null ? "removed" : before[w] === null ? "added" : "changed"}` : `${w}: ${before[w] ?? "not set"} → ${after[w] ?? "not set"}`,
  );
}

const PAGE = 50;
export const WAITS_FOR_FEE = "(j.status = 'To book' AND j.fee_before_visit = 1 AND j.fee_paid_at IS NULL)";

/** Lower case the way SQLite does it: only A to Z. */
const lower = (s: string) => s.replace(/[A-Z]/g, (l) => l.toLowerCase());
/** The words of a search. Something that looks like a phone number is one word, however it is spaced. */
export const searchWords = (q: string) => (/^[+\d\s()\-.]+$/.test(q) ? [q.replace(/[\s()]/g, "")] : q.split(/\s+/)).filter(Boolean).slice(0, 6);

/** Jobs in which every word of the search is somewhere: on the Job, or with one of its two Contacts. */
function searching(q: string): { people: string[]; where: string[]; binds: { people: string[]; where: string[] } } {
  const out = { people: [] as string[], where: [] as string[], binds: { people: [] as string[], where: [] as string[] } };
  searchWords(lower(q.trim().slice(0, 200))).forEach((word, i) => {
    const digits = searchDigits(word);
    const phone = digits.length >= 3 && /^[+\d().-]+$/.test(word);
    out.people.push(`people${i} AS MATERIALIZED (
      SELECT c.id FROM contact c LEFT JOIN contact_company l ON l.contact_id = c.id LEFT JOIN contact o ON o.id = l.company_id
      WHERE c.business_id = :business AND (instr(lower(c.name), ?) > 0 OR instr(lower(o.name), ?) > 0${phone ? " OR EXISTS (SELECT 1 FROM contact_phone p WHERE p.contact_id = c.id AND instr(p.national, ?) > 0)" : ""}))`);
    out.binds.people.push(word, word, ...(phone ? [digits] : []));
    out.where.push(`(instr(lower('ar' || j.number || char(10) || j.service_line || char(10) || j.service_suburb || char(10) || j.appliance_type || char(10) || ${["partner_reference", "payer_reference", "brand", "model", "serial_number"].map((x) => `COALESCE(j.${x}, '')`).join(" || char(10) || ")}), ?) > 0
      OR j.partner_id IN (SELECT id FROM partner WHERE business_id = :business AND instr(lower(name), ?) > 0)
      OR j.customer_id IN (SELECT id FROM people${i}) OR j.payer_id IN (SELECT id FROM people${i}))`);
    out.binds.where.push(word, word);
  });
  return out;
}

export function jobRoutes() {
  const r = new Hono<AppContext>();
  r.use(requireRole("office"));
  r.onError((err, c) => (err instanceof Invalid ? c.json({ error: err.message }, 400) : Promise.reject(err)));

  r.post("/", async (c) => {
    const db = c.var.db;
    const b = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, any>;

    const { columns } = await readDetails(db, b, null);
    if (!columns.customer_id) fail("customer_not_found");
    if (!columns.service_line && !columns.service_suburb) fail("service_address_required");
    if (!columns.appliance_type) fail("appliance_type_required");
    if (!columns.reported_fault) fail("reported_fault_required");
    const leadChannel = b.leadChannel == null ? null : LEAD_CHANNELS.includes(b.leadChannel) ? (b.leadChannel as LeadChannel) : fail("unknown_lead_channel")!;

    const id = crypto.randomUUID();
    const now = c.var.deps.clock.now();
    const row: Details["columns"] = {
      payer_id: columns.customer_id!, warranty: 0,
      // Unless told otherwise, the client pays first: a partner job or a Warranty Job is booked straight away.
      fee_before_visit: columns.warranty !== 1 && !columns.partner_id ? 1 : 0,
      ...columns, id, status: "To book", lead_channel: leadChannel, created_at: now, created_by: c.var.user.id,
    };
    await db.batch([
      db
        .prepare(`INSERT INTO job (business_id, number, ${Object.keys(row).join(", ")}) VALUES (:business, (SELECT COALESCE(MAX(number), ${FIRST_OWN_NUMBER - 1}) + 1 FROM job WHERE number >= ${FIRST_OWN_NUMBER} AND business_id = :business), ${Object.keys(row).map(() => "?").join(", ")})`)
        .bind(...Object.values(row)),
      db.prepare("INSERT INTO job_event (id, job_id, at, by_user, from_status, to_status) VALUES (?, ?, ?, ?, NULL, 'To book')").bind(
        crypto.randomUUID(), id, now, c.var.user.id,
      ),
    ]);
    return c.json(await loadJob(c, id), 201);
  });

  /**
   * Jobs that the one being filled in may already be: one with the same partner number, or an open one for the same person or phone number
   * and the same kind of appliance. It is asked before saving, and only warns. It is a POST so that nothing typed is in an address.
   */
  r.post("/alike", async (c) => {
    const b = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, any>;
    const { results } = await c.var.db
      .prepare(
        `SELECT j.number, j.status, j.appliance_type AS appliance, cu.name AS customerName, (j.partner_id IS ?1 AND lower(j.partner_reference) = lower(?2)) IS 1 AS same_number
         FROM job j JOIN contact cu ON cu.id = j.customer_id
         WHERE j.business_id = :business AND ((j.partner_id = ?1 AND lower(j.partner_reference) = lower(?2))
           OR (j.status IN (${JOB_STATUSES.filter(isOpen).map((s) => `'${s}'`).join(",")}) AND j.appliance_type = ?4 AND (j.customer_id = ?3 OR EXISTS (
             SELECT 1 FROM contact_phone theirs JOIN contact_phone ours ON ours.national = theirs.national WHERE theirs.contact_id = j.customer_id AND ours.contact_id = ?3 AND ours.national != ''))))
         ORDER BY same_number DESC, j.number DESC LIMIT 5`,
      )
      .bind(text(b.partnerId), text(b.partnerReference), text(b.customerId), text(b.appliance?.type))
      .all<{ number: number; status: string; appliance: string; customerName: string; same_number: number }>();
    return c.json(results.map(({ same_number, ...job }) => ({ ...job, samePartnerNumber: same_number === 1 })));
  });

  /** A page of Jobs, newest first: `status` (one or more) or `open`, the month they were `closed` in, words to search for in `q`, and `page`. */
  r.get("/", async (c) => {
    const asked = c.req.queries("status") ?? [];
    // By name, so that the index on the status finds the few that are open among all the closed ones.
    const statuses = c.req.query("open") === "true" ? JOB_STATUSES.filter(isOpen) : asked;
    const page = Math.min(Math.max(1, Math.trunc(Number(c.req.query("page"))) || 1), 100_000);
    const search = searching(c.req.query("q") ?? "");
    const month = c.req.query("closed") ?? null;
    if (month !== null && !/^\d{4}-\d{2}$/.test(month)) return c.json({ error: "invalid_month" }, 400);
    const where = ["j.business_id = :business", ...(statuses.length ? [`j.status IN (${statuses.map(() => "?").join(",")})`] : []), ...(month ? ["j.closed_on BETWEEN ? AND ?"] : []), ...search.where].join(" AND ");
    // In To book, the Jobs that can be booked now come first.
    const order = `${asked.length === 1 && asked[0] === "To book" ? `${WAITS_FOR_FEE}, ` : ""}j.number DESC`;
    const { results } = await c.var.db
      .prepare(
        `${search.people.length ? `WITH ${search.people.join(", ")}` : ""} ${JOB_SELECT}
         WHERE j.id IN (SELECT j.id FROM job j WHERE ${where} ORDER BY ${order} LIMIT ${PAGE + 1} OFFSET ${(page - 1) * PAGE}) ORDER BY ${order}`,
      )
      .bind(...search.binds.people, ...statuses, ...(month ? [`${month}-01`, `${month}-31`] : []), ...search.binds.where)
      .all<JobRow>();
    const today = capeTownDate(c.var.deps.clock.now());
    return c.json({
      jobs: results.slice(0, PAGE).map((row) => {
        const { id, number, status, labels, next, customer, appliance, serviceAddress, partner, partnerReference, fromBigin } = toJob(row, today);
        return {
          id, number, status, labels, next, customerName: customer.name, appliance: { type: appliance.type, brand: appliance.brand },
          place: serviceAddress.suburb || serviceAddress.line, partner: partner?.name ?? null, partnerReference, fromBigin,
        };
      }),
      page,
      pageSize: PAGE,
      more: results.length > PAGE,
    });
  });

  /** How many Jobs are in each status. */
  r.get("/counts", async (c) => {
    const { results } = await c.var.db.prepare("SELECT status, COUNT(*) AS n FROM job WHERE business_id = :business GROUP BY status").all<{ status: string; n: number }>();
    const counts = new Map(results.map((x) => [x.status, x.n]));
    return c.json(Object.fromEntries(JOB_STATUSES.map((status) => [status, counts.get(status) ?? 0])));
  });

  /** One Job, by its id or by its number ("AR9010"), as in the address of its page. */
  r.get("/:id", async (c) => {
    const id = await jobIdOf(c.var.db, c.req.param("id"));
    const job = id ? await loadJob(c, id) : null;
    return job ? c.json(job) : c.json({ error: "not_found" }, 404);
  });

  /**
   * Changes what is known about an open Job: the problem, its two Contacts, the address, the partner, who pays and the appliance.
   * Send only what changes. The history says what each was and is now. A Contact's own address stays as it is.
   */
  r.patch("/:id", async (c) => {
    const db = c.var.db;
    const id = c.req.param("id");
    const before = await loadJob(c, id);
    if (!before) return c.json({ error: "not_found" }, 404);
    if (!isOpen(before.status)) return c.json({ error: "job_not_open" }, 400);
    const { columns, words } = await readDetails(db, ((await c.req.json().catch(() => null)) ?? {}) as Record<string, any>, before);
    const lines = changesInWords(before, words);
    const names = Object.keys(columns);
    if (names.length === 0) return c.json(before);

    const [update] = await db.batch([
      db.prepare(`UPDATE job SET ${names.map((n) => `${n} = ?`).join(", ")} WHERE id = ? AND status != 'Closed' AND business_id = :business`).bind(...Object.values(columns), id),
      ...(lines.length ? [jobNote(c, id, "edit", lines.join("\n"), "changes() > 0")] : []),
    ]);
    if ((update?.meta.changes ?? 0) === 0) return c.json({ error: "conflict" }, 409);
    // With travel km switched on, the Visits' km are worked out again, unless somebody typed them in.
    const moved = "Address" in words && words.Address !== inWords(before).Address;
    const queued = moved && c.var.deps.features.travelKm ? await queueJobLookups(db, id, c.var.deps.clock.now()) : [];
    const job = await loadJob(c, id);
    await calculateAfterResponse(c, queued);
    return c.json(job);
  });

  const saved = async (c: Ctx, id: string, res: EventOutcome) =>
    res.ok ? c.json(await loadJob(c, id)) : c.json({ error: res.error }, res.error === "not_found" ? 404 : res.error === "conflict" ? 409 : 400);

  /** Ends the copy from Bigin for this one Job, so that it can be worked on here. There is no way back (ADR 0016). */
  r.post("/:id/work-here", async (c) => {
    const id = c.req.param("id");
    if (!(await loadJob(c, id))) return c.json({ error: "not_found" }, 404);
    const done = await c.var.db.prepare("UPDATE job_bigin SET here_at = ? WHERE job_id = ? AND here_at IS NULL AND business_id = :business").bind(c.var.deps.clock.now(), id).run();
    if (done.meta.changes > 0) await recordJobNote(c, id, "bigin", "Worked on here from now on. Changes in Bigin no longer reach this job");
    return c.json(await loadJob(c, id));
  });

  /** The Office looked at a report that came in late. */
  r.post("/:id/looked", async (c) => {
    const id = c.req.param("id");
    if (!(await loadJob(c, id))) return c.json({ error: "not_found" }, 404);
    await c.var.db.prepare("UPDATE job SET look_at = NULL WHERE id = ? AND business_id = :business").bind(id).run();
    return c.json(await loadJob(c, id));
  });

  /** The Office moves a Job by hand, to any status. Opening a closed one again needs to say why. */
  r.post("/:id/transition", async (c) => {
    const b = ((await c.req.json().catch(() => null)) ?? {}) as { to?: unknown; reason?: unknown; note?: unknown };
    const id = c.req.param("id");
    const note = text(b.note);
    if (!note) {
      const job = await c.var.db.prepare("SELECT status FROM job WHERE id = ? AND business_id = :business").bind(id).first<{ status: string }>();
      if (job && !isOpen(job.status)) return c.json({ error: "note_required" }, 400);
    }
    return saved(c, id, await applyJobEvent(c, id, { type: "movedByHand", to: b.to, reason: b.reason }, note));
  });

  /** Something the Office did that isn't saved anywhere else, such as sending the quote. The lifecycle says where the Job goes. */
  r.post("/:id/step", async (c) => {
    const b = ((await c.req.json().catch(() => null)) ?? {}) as { step?: unknown; reason?: unknown; note?: unknown };
    const id = c.req.param("id");
    const event = await officeStep(c.var.db, id, b.step, b.reason);
    if (!event) return c.json({ error: "unknown_step" }, 400);
    const done = await applyJobEvent(c, id, event, text(b.note));
    // A quote covers the parts that were still needed, and a yes to it covers them too.
    if (done.ok && event.type === "quoteSent") await c.var.db.batch(movedTo(c, id, "Quoted", "part.status = 'Needed'", []));
    if (done.ok && event.type === "approved") await c.var.db.batch(movedTo(c, id, "Approved", "part.status IN ('Needed', 'Quoted')", []));
    return saved(c, id, done);
  });

  r.get("/:id/timeline", async (c) => {
    const { results } = await c.var.db.prepare(
      `SELECT e.kind, e.at, u.name AS by_name, e.from_status, e.to_status, e.outcome, e.note
       FROM job_event e JOIN job j ON j.id = e.job_id JOIN app_user u ON u.id = e.by_user WHERE e.job_id = ? AND j.business_id = :business ORDER BY e.at, e.rowid`,
    )
      .bind(c.req.param("id"))
      .all<{ kind: string; at: number; by_name: string; from_status: string | null; to_status: string; outcome: string | null; note: string | null }>();
    if (results.length === 0 && !(await loadJob(c, c.req.param("id")))) return c.json({ error: "not_found" }, 404);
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

/** What a Job or Visit is asked through: `job` by the Job's own id, `visit` and `part` by one of theirs. */
type Through = "job" | "visit" | "part";
/**
 * Refuses any change to a Job that is still copied from Bigin, whichever route asks for it (ADR 0016).
 * It goes before the routes, so that a new one is covered without anybody thinking of it.
 */
export const unlessFromBigin = (through: Through): import("hono").MiddlewareHandler<AppContext> => async (c, next) => {
  if (c.req.method === "GET" || ALLOWED_ON_COPIES.some((end) => c.req.path.endsWith(end)) || LABELS_A_PHOTO(c.req)) return next();
  const column = through === "job" ? "id" : "job_id";
  const copied = await c.var.db
    .prepare(`SELECT 1 FROM job_bigin WHERE here_at IS NULL AND job_id = (SELECT ${column} FROM ${through} WHERE id = ? AND business_id = :business) AND business_id = :business`)
    .bind(c.req.param("id"))
    .first();
  return copied ? c.json({ error: "change_in_bigin" }, 409) : next();
};
/** Taking the Job over, noting a message to the client, and looking for other Jobs, which change nothing about the Job. */
const ALLOWED_ON_COPIES = ["/work-here", "/messages", "/seen-before"];
/** Saying what is on a photo changes nothing in Bigin, and photos from there come without a kind (ADR 0029). */
const LABELS_A_PHOTO = (req: { method: string; path: string }) => req.method === "PATCH" && /\/photos\/[^/]+$/.test(req.path);

/** Jobs a Contact appears on, newest first, with the role(s) they play. For a company, also those of its people, with their names. */
export async function jobsForContact(db: BusinessDb, contactId: string) {
  const { results } = await db
    .prepare(
      `WITH ours AS (SELECT ?1 AS id UNION SELECT contact_id FROM contact_company WHERE company_id = ?1 AND business_id = :business)
       SELECT j.id, j.number, j.status, j.created_at, j.appliance_type, j.reported_fault, j.service_line, j.service_suburb,
         j.customer_id IN ours AS at_address, j.payer_id IN ours AS billing,
         (SELECT name FROM contact WHERE id = CASE WHEN j.customer_id IN ours THEN j.customer_id ELSE j.payer_id END AND id != ?1) AS person
       FROM job j WHERE j.business_id = :business AND (j.customer_id IN ours OR j.payer_id IN ours) ORDER BY j.number DESC LIMIT 100`,
    )
    .bind(contactId)
    .all<{ id: string; number: number; status: string; created_at: number; appliance_type: string; reported_fault: string; service_line: string; service_suburb: string; at_address: number; billing: number; person: string | null }>();
  return results.map((j) => ({
    id: j.id,
    number: j.number,
    status: j.status,
    createdAt: j.created_at,
    applianceType: j.appliance_type,
    reportedFault: j.reported_fault,
    address: joinAddress(j.service_line, j.service_suburb),
    roles: [j.at_address === 1 && "Customer", j.billing === 1 && "Payer"].filter((x): x is string => Boolean(x)),
    person: j.person,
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
          "SELECT EXISTS (SELECT 1 FROM part WHERE job_id = ? AND status NOT IN ('Arrived', 'Fitted') AND business_id = :business) AS parts",
        )
        .bind(jobId)
        .first<{ parts: number }>();
      return { type: step, partsToOrder: waiting?.parts === 1 };
    }
    default:
      return null;
  }
}

/** How each event reads on the timeline. A Visit that is booked or taken off writes its own line. */
function describeEvent(event: JobEvent): string | null {
  switch (event.type) {
    case "feePaid": return "Fee marked as paid";
    case "feeNotPaid": return "Fee marked as not paid";
    case "visitBooked": return null;
    case "visitTakenOff": return null;
    case "visitSaved": return `Visit report: ${event.result.toLowerCase()}`;
    case "reportCorrected": return `Visit report corrected: ${event.result.toLowerCase()}`;
    case "takenToWorkshop": return "Taken to the workshop";
    case "workshopDone": return "Workshop repair done";
    case "quoteSent": return "Quote sent";
    case "approved": return "Quote approved";
    case "partsApproved": return "Parts approved";
    case "partsOrdered": return "Parts ordered";
    case "partsArrived": return "All parts are in";
    case "partsMissing": return "A part is outstanding again";
    case "partsBack": return `Parts back to ${event.to.toLowerCase()}`;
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
        `UPDATE job SET status = ?1, outcome = ?2, closed_on = ?3, in_workshop = ?4, fee_paid_at = ?5, gate_code = iif(?1 = 'Closed', NULL, gate_code)
         WHERE id = ?6 AND status = ?7 AND in_workshop = ?8 AND fee_paid_at IS ?9 AND business_id = :business`,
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

  // Nobody should drive to a Job that is closed, or that waits to be booked again.
  if (moved && was.visitPlanned && (closed || (event.type === "movedByHand" && next.status === "To book"))) await takeOffLaterDays(c, id);
  if (moved) {
    const transition: JobTransition = { jobId: id, from: was.status, to: next.status, closingReason: closed ? next.reason : null, at: now, byUserId: c.var.user.id };
    for (const listener of c.var.jobListeners) await listener(transition, { db });
  }
  return { ok: true };
}

/** With `when`, the note is written only if the change just before it in the same batch went through. */
export const jobNote = (c: Ctx, jobId: string, kind: string, note: string, when: "changes() > 0" | "1" = "1") =>
  c.var.db
    .prepare(
      `INSERT INTO job_event (id, job_id, at, by_user, from_status, to_status, note, kind) SELECT ?, ?, ?, ?, status, status, ?, ? FROM job WHERE id = ? AND ${when} AND business_id = :business`,
    )
    .bind(crypto.randomUUID(), jobId, c.var.deps.clock.now(), c.var.user.id, note, kind, jobId);

/** Adds a non-status entry (e.g. a Visit change) to a Job's timeline. */
export async function recordJobNote(c: Ctx, jobId: string, kind: string, note: string) {
  await jobNote(c, jobId, kind, note).run();
}
