import { isVisitResult, type VisitResult } from "../domain/job-lifecycle";
import { partText } from "../domain/part-text";
import type { BusinessDb } from "./business";
import { selectByIds } from "./by-ids";
import { applyJobEvent, jobNote, text, upper, type Ctx } from "./jobs";
import { itemsById } from "./ledger";
import { TECHNICIAN_NAME } from "./sql";
import { atTheEnd, describeDay } from "./visits";

export interface Part {
  /** Empty when the Technician didn't know it. */
  partNumber: string;
  description: string;
  quantity: number;
  /** Set when the part was picked from the Zoho Books item list. */
  itemId?: string | null;
  /** Ex-VAT ZAR from the item list at close-out. Office only: never sent to Technicians. */
  unitPrice?: number | null;
  /** Needed again, because the one that arrived was the wrong part. */
  wrong?: true;
}

export interface CloseOut {
  /** Null until the report is in, and for a Visit from Bigin. */
  result: VisitResult | null;
  workNotes: string | null;
  partsUsed: Part[];
  partsNeeded: Part[];
  photos: { id: string }[];
}

/**
 * What was recorded on each Visit: how it ended, work notes, parts used and needed, and photo ids.
 * Prices are included only when `withPrices` is set (Office views).
 */
export async function closeOutsFor(db: BusinessDb, visitIds: string[], { withPrices = false } = {}): Promise<Map<string, CloseOut>> {
  const out = new Map<string, CloseOut>(visitIds.map((id) => [id, { result: null, workNotes: null, partsUsed: [], partsNeeded: [], photos: [] }]));
  if (visitIds.length === 0) return out;
  type PartRow = { visit_id: string; kind: "used" | "needed"; part_number: string; description: string; quantity: number; item_id: string | null; unit_price: number | null; wrong: number };
  const [notes, parts, photos] = await selectByIds<[{ id: string; result: VisitResult | null; work_notes: string | null }[], PartRow[], { id: string; visit_id: string }[]]>(
    db,
    visitIds,
    "SELECT id, result, work_notes FROM visit WHERE id IN (:ids) AND business_id = :business",
    "SELECT visit_id, kind, part_number, description, quantity, item_id, unit_price, wrong_order_id IS NOT NULL AS wrong FROM visit_part WHERE visit_id IN (:ids) AND business_id = :business ORDER BY kind, position, rowid",
    "SELECT id, visit_id FROM visit_photo WHERE visit_id IN (:ids) AND business_id = :business ORDER BY created_at, rowid",
  );
  for (const n of notes) Object.assign(out.get(n.id)!, { result: n.result, workNotes: n.work_notes });
  for (const p of parts) {
    const part: Part = { partNumber: p.part_number, description: p.description, quantity: p.quantity, ...(p.wrong === 1 && { wrong: true as const }) };
    if (withPrices && p.item_id) Object.assign(part, { itemId: p.item_id, unitPrice: p.unit_price });
    out.get(p.visit_id)![p.kind === "used" ? "partsUsed" : "partsNeeded"].push(part);
  }
  for (const ph of photos) out.get(ph.visit_id)!.photos.push({ id: ph.id });
  return out;
}

/** What is wrong with a report, as the code that goes to the screen. */
export class InvalidReport extends Error {}
export class InvalidPart extends InvalidReport {}

export function parseParts(raw: unknown): Part[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > 50) throw new InvalidPart("invalid_part");
  return raw.map((p) => {
    const partNumber = text(p?.partNumber) ?? "";
    const description = text(p?.description) ?? "";
    const quantity = p?.quantity ?? 1;
    const itemId = text(p?.itemId);
    if ((itemId && itemId.length > 100) || !description || partNumber.length > 60 || description.length > 200 || !Number.isInteger(quantity) || quantity < 1 || quantity > 999) {
      throw new InvalidPart("invalid_part");
    }
    return itemId ? { partNumber, description, quantity, itemId } : { partNumber, description, quantity };
  });
}

/** A Visit as the form for its report needs it. The same for the Technician and the Office, so it holds nothing that a Technician may not see. */
export interface ReportForm {
  id: string;
  jobId: string;
  jobNumber: number;
  date: string;
  status: "Planned" | "Done";
  fromBigin: boolean;
  technicianName: string;
  customerName: string;
  appliance: { type: string; brand: string | null; model: string | null; serialNumber: string | null };
  result: VisitResult | null;
  workNotes: string | null;
  /** What this report said is needed. Once a part is `ordered`, the report can't take it back. */
  partsNeeded: (Part & { ordered: boolean })[];
  /** The parts that had arrived for this Visit. */
  arrived: { id: string; partNumber: string; description: string; wrong: boolean; ordered: boolean }[];
  photos: string[];
}

export async function reportForm(db: BusinessDb, visitId: string): Promise<ReportForm | null> {
  const [visits, needed, arrived, photos] = await db.batch<any>([
    db
      .prepare(
        `SELECT v.id, v.job_id, v.date, v.status, v.result, v.work_notes, ${TECHNICIAN_NAME} AS technician_name, j.number, j.appliance_type, j.brand, j.model, j.serial_number, cu.name AS customer_name,
           EXISTS (SELECT 1 FROM job_bigin WHERE job_id = j.id AND here_at IS NULL) AS from_bigin
         FROM visit v JOIN job j ON j.id = v.job_id JOIN contact cu ON cu.id = j.customer_id JOIN app_user u ON u.id = v.technician_id WHERE v.id = ? AND v.business_id = :business`,
      )
      .bind(visitId),
    db
      .prepare("SELECT part_number, description, quantity, part_order_id IS NOT NULL AS ordered FROM visit_part WHERE visit_id = ? AND kind = 'needed' AND wrong_order_id IS NULL AND business_id = :business ORDER BY position, rowid")
      .bind(visitId),
    // Without the ones that another Visit fitted, or that another report said were wrong.
    db
      .prepare(
        `SELECT o.id, o.part_number, o.description, w.id IS NOT NULL AS wrong, w.part_order_id IS NOT NULL AS ordered
         FROM part_order o JOIN visit v ON v.job_id = o.job_id LEFT JOIN visit_part w ON w.wrong_order_id = o.id AND w.visit_id = v.id
         WHERE v.id = ?1 AND o.arrived_at IS NOT NULL AND o.business_id = :business
           AND NOT EXISTS (SELECT 1 FROM visit_part p WHERE p.visit_id != ?1 AND (p.wrong_order_id = o.id OR (p.kind = 'used' AND p.part_order_id = o.id))) ORDER BY o.created_at, o.rowid`,
      )
      .bind(visitId),
    db.prepare("SELECT id FROM visit_photo WHERE visit_id = ? AND business_id = :business ORDER BY created_at, rowid").bind(visitId),
  ]);
  const v = visits!.results[0];
  if (!v) return null;
  return {
    id: v.id,
    jobId: v.job_id,
    jobNumber: v.number,
    date: v.date,
    status: v.status,
    fromBigin: v.from_bigin === 1,
    technicianName: v.technician_name,
    customerName: v.customer_name,
    appliance: { type: v.appliance_type, brand: v.brand, model: v.model, serialNumber: v.serial_number },
    result: v.result,
    workNotes: v.work_notes,
    partsNeeded: needed!.results.map((p) => ({ partNumber: p.part_number, description: p.description, quantity: p.quantity, ordered: p.ordered === 1 })),
    arrived: arrived!.results.map((o) => ({ id: o.id, partNumber: o.part_number, description: o.description, wrong: o.wrong === 1, ordered: o.ordered === 1 })),
    photos: photos!.results.map((p) => p.id),
  };
}

/** What somebody filled in, checked. */
export interface Report {
  result: VisitResult;
  workNotes: string;
  /** Undefined leaves the Job as it is. */
  model?: string | null;
  serialNumber?: string | null;
  needed: Part[];
  /** Orders that turned out to be the wrong part. */
  wrong: string[];
  /** Not asked in the form: a finished Visit fits what had arrived. */
  used: Part[];
}

/** `already`: the parts of this report that are ordered by now, and stay on it. */
export function readReport(body: unknown, already?: Pick<ReportForm, "partsNeeded" | "arrived">): Report {
  const b = (body ?? {}) as Record<string, unknown>;
  const fail = (code: string): never => {
    throw new InvalidReport(code);
  };
  if (!isVisitResult(b.result)) return fail("result_required");
  const workNotes = text(b.workNotes) ?? fail("work_notes_required")!;
  if (workNotes.length > 4000) fail("work_notes_too_long");
  const short = (v: unknown) => {
    const s = upper(v);
    return s !== null && s.length > 100 ? fail("too_long") : s;
  };
  const forParts = b.result === "Parts needed";
  const needed = forParts ? parseParts(b.partsNeeded) : [];
  const wrong = forParts && Array.isArray(b.wrongParts) ? b.wrongParts.filter((id) => typeof id === "string").slice(0, 50) : [];
  if (forParts && needed.length + wrong.length === 0 && !already?.partsNeeded.some((p) => p.ordered) && !already?.arrived.some((o) => o.ordered)) fail("parts_required");
  return {
    result: b.result,
    workNotes,
    ...("model" in b && { model: short(b.model) }),
    ...("serialNumber" in b && { serialNumber: short(b.serialNumber) }),
    needed,
    wrong,
    used: parseParts(b.partsUsed),
  };
}

/** Everything of a report that isn't on the Visit itself. It is saved only when the Visit was, in the same batch before it. */
async function rest(c: Ctx, visit: { id: string; jobId: string }, reportId: string | null, saveId: string, report: Report): Promise<D1PreparedStatement[]> {
  const db = c.var.db;
  // The ids are worked out from the save, so that the same report twice at the same moment is still there once.
  const COLUMNS = "INSERT OR IGNORE INTO visit_part (id, business_id, visit_id, kind, position, part_number, description, quantity, item_id, unit_price, part_order_id, wrong_order_id)";
  const saved = "EXISTS (SELECT 1 FROM visit WHERE id = ? AND status = 'Done' AND report_id IS ? AND business_id = :business)";
  // Parts picked from the item list keep their link and take the item's price; an id that is no longer on the list is saved as a typed-in part.
  const items = await itemsById(db, c.var.deps.features.itemSearch ? [...report.used, ...report.needed].flatMap((p) => (p.itemId ? [p.itemId] : [])) : []);
  const typed = (kind: "used" | "needed") => (p: Part, i: number) => {
    const item = p.itemId ? items.get(p.itemId) : undefined;
    return db
      .prepare(`${COLUMNS} SELECT ?, :business, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL WHERE ${saved}`)
      .bind(`${saveId}-${kind}-${i}`, visit.id, kind, i, p.partNumber, p.description, p.quantity, item ? p.itemId : null, item ? item.rate : null, visit.id, reportId);
  };
  /** A line about a part that had arrived, unless another report already said what became of it. */
  const fromOrder = (kind: "used" | "needed", which: string, ...values: string[]) =>
    db
      .prepare(
        `${COLUMNS} SELECT ? || o.id, :business, ?, '${kind}', 100 + ROW_NUMBER() OVER (ORDER BY o.created_at, o.rowid), o.part_number, o.description, o.quantity, NULL, NULL, ${kind === "used" ? "o.id, NULL" : "NULL, o.id"}
         FROM part_order o WHERE o.job_id = ? AND ${which} AND o.arrived_at IS NOT NULL AND o.business_id = :business
           AND NOT EXISTS (SELECT 1 FROM visit_part p WHERE p.wrong_order_id = o.id OR (p.kind = 'used' AND p.part_order_id = o.id)) AND ${saved}`,
      )
      .bind(`${saveId}-${kind}-`, visit.id, visit.jobId, ...values, visit.id, reportId);

  return [
    ...report.used.map(typed("used")),
    ...report.needed.map(typed("needed")),
    ...report.wrong.map((id) => fromOrder("needed", "o.id = ?", id)),
    ...(report.result === "Finished" ? [fromOrder("used", "1")] : []),
    ...(await onAppliance(c, visit.jobId, report)),
  ];
}

/** Puts the model and serial number on the Job, with a line in the history. A closed Job stays as it is. */
async function onAppliance(c: Ctx, jobId: string, report: Report): Promise<D1PreparedStatement[]> {
  const db = c.var.db;
  const now = await db.prepare("SELECT model, serial_number FROM job WHERE id = ? AND business_id = :business").bind(jobId).first<{ model: string | null; serial_number: string | null }>();
  const model = report.model === undefined ? now!.model : report.model;
  const serial = report.serialNumber === undefined ? now!.serial_number : report.serialNumber;
  const line = (word: string, was: string | null, is: string | null) => (was === is ? [] : [`${word}: ${was ?? "not set"} → ${is ?? "not set"}`]);
  const lines = [...line("Model", now!.model, model), ...line("Serial number", now!.serial_number, serial)];
  if (lines.length === 0) return [];
  return [
    db.prepare("UPDATE job SET model = ?1, serial_number = ?2 WHERE id = ?3 AND status != 'Closed' AND (model IS NOT ?1 OR serial_number IS NOT ?2) AND business_id = :business").bind(model, serial, jobId),
    jobNote(c, jobId, "edit", lines.join("\n"), "changes() > 0"),
  ];
}

/** A report that is on its Visit, and may still have to move the Job. */
interface Saved {
  id: string;
  jobId: string;
  result: VisitResult;
  jobMoved: boolean;
}

/** Moves the Job along once. False when that didn't work, so that the report is sent again and goes on from here. */
async function moveJob(c: Ctx, saved: Saved): Promise<boolean> {
  if (saved.jobMoved) return true;
  const done = await applyJobEvent(c, saved.jobId, { type: "visitSaved", result: saved.result });
  if (!done.ok) return false;
  await c.var.db.prepare("UPDATE visit SET job_moved = 1 WHERE id = ? AND business_id = :business").bind(saved.id).run();
  return true;
}

/** Fills in the report of a planned Visit. The report's own id is what makes the second try find the first. */
async function putReport(c: Ctx, visit: { id: string; jobId: string; date: string; technicianId?: string }, report: Report, reportId: string, note: string, more: D1PreparedStatement[] = []): Promise<boolean> {
  const [update] = await c.var.db.batch([
    c.var.db
      .prepare(`UPDATE visit SET status = 'Done', result = ?1, work_notes = ?2, report_id = ?3, job_moved = 0 WHERE id = ?4 AND status = 'Planned' AND (?5 IS NULL OR technician_id = ?5) AND business_id = :business`)
      .bind(report.result, report.workNotes, reportId, visit.id, visit.technicianId ?? null),
    jobNote(c, visit.jobId, "visit", note, "changes() > 0"),
    ...(await rest(c, visit, reportId, reportId, report)),
    ...more,
  ]);
  return (update?.meta.changes ?? 0) > 0;
}

/** For the Office to look at. It is only written when this report was saved. */
const lookAt = (db: BusinessDb, jobId: string, reportId: string, why: string) =>
  db.prepare("UPDATE job SET look_at = ? WHERE id = ? AND EXISTS (SELECT 1 FROM visit WHERE report_id = ? AND business_id = :business) AND business_id = :business").bind(why, jobId, reportId);

export type SentReport = { ok: true; id: string; result: VisitResult } | { ok: false; error: "not_found" | "invalid_report_id" | "conflict" };

/**
 * A Technician's report. It is saved whatever the Office did to the Visit since the phone last saw it, because they were there:
 * when the Visit isn't theirs to finish any more, the report gets a Visit of its own, and the Job says that the Office should look.
 * `seen` is the day that the Visit was on, on the phone.
 */
export async function sendReport(c: Ctx, visitId: string, reportId: string, seen: string | null, report: Report, extras: (visit: { id: string; jobId: string; date: string }) => D1PreparedStatement[]): Promise<SentReport> {
  const db = c.var.db;
  const me = c.var.user;
  const find = () =>
    db
      .prepare("SELECT id, job_id AS jobId, technician_id AS technicianId, result, job_moved AS jobMoved FROM visit WHERE report_id = ? AND business_id = :business")
      .bind(reportId)
      .first<{ id: string; jobId: string; technicianId: string; result: VisitResult; jobMoved: number }>();
  const finish = async (saved: NonNullable<Awaited<ReturnType<typeof find>>>): Promise<SentReport> => {
    if (saved.technicianId !== me.id) return { ok: false, error: "invalid_report_id" };
    return (await moveJob(c, { ...saved, jobMoved: saved.jobMoved === 1 })) ? { ok: true, id: saved.id, result: saved.result } : { ok: false, error: "conflict" };
  };
  const before = await find();
  if (before) return finish(before);

  type Row = { id: string; jobId: string; technicianId: string; date: string; status: string; technician: string };
  const now = await db
    .prepare(`SELECT v.id, v.job_id AS jobId, v.technician_id AS technicianId, v.date, v.status, ${TECHNICIAN_NAME} AS technician FROM visit v JOIN app_user u ON u.id = v.technician_id WHERE v.id = ? AND v.business_id = :business`)
    .bind(visitId)
    .first<Row>();
  const mine = now?.technicianId === me.id ? now : null;
  if (mine?.status === "Planned") {
    const moved = seen !== null && seen !== mine.date ? [lookAt(db, mine.jobId, reportId, `${me.name}'s report came in after the visit was moved from ${describeDay(seen)} to ${describeDay(mine.date)}.`)] : [];
    await putReport(c, mine, report, reportId, `${me.name} sent the report of ${describeDay(mine.date)}`, [...moved, ...extras(mine)]);
  } else {
    const was = mine ?? (await db.prepare("SELECT job_id AS jobId, date FROM visit_before WHERE visit_id = ? AND technician_id = ? AND business_id = :business").bind(visitId, me.id).first<{ jobId: string; date: string }>());
    if (!was) return { ok: false, error: "not_found" };
    const answered = now?.status === "Done";
    const why = !now ? "after the visit was taken off" : answered ? "when there already was one" : `after the visit went to ${now.technician}`;
    const own = { id: crypto.randomUUID(), jobId: was.jobId, date: was.date };
    await db.batch([
      db
        .prepare(
          `INSERT OR IGNORE INTO visit (id, business_id, job_id, technician_id, date, start_time, duration_minutes, position, status, result, work_notes, report_id, job_moved, created_at, created_by)
           VALUES (?1, :business, ?2, ?3, ?4, '', 0, ${atTheEnd("?3", "?4")}, 'Done', ?5, ?6, ?7, ?8, ?9, ?3)`,
        )
        // Where another report already moved the Job, this one doesn't.
        .bind(own.id, was.jobId, me.id, was.date, report.result, report.workNotes, reportId, answered ? 1 : 0, c.var.deps.clock.now()),
      jobNote(c, was.jobId, "visit", `${me.name} sent the report of ${describeDay(was.date)}, ${why}`, "changes() > 0"),
      ...(await rest(c, own, reportId, reportId, report)),
      lookAt(db, was.jobId, reportId, `${me.name}'s report of ${describeDay(was.date)} came in ${why}. It is under Visits by itself.`),
      ...extras(own),
    ]);
  }
  // Nothing there means that the Office changed the Visit at this very moment. The next try sees that.
  const after = await find();
  return after ? finish(after) : { ok: false, error: "conflict" };
}

/** The Office fills in the report of a Visit that has none. */
export async function fillInReport(c: Ctx, visit: ReportForm, report: Report): Promise<boolean> {
  const done = await putReport(c, visit, report, crypto.randomUUID(), `The office filled in ${visit.technicianName}'s report of ${describeDay(visit.date)}`);
  return done && moveJob(c, { ...visit, result: report.result, jobMoved: false });
}

/** The Office changes a report. Parts that were ordered for it stay on it. */
export async function correctReport(c: Ctx, visit: ReportForm, report: Report): Promise<boolean> {
  const db = c.var.db;
  const v = (await db
    .prepare(
      `SELECT report_id, job_moved, NOT EXISTS (SELECT 1 FROM visit o WHERE o.job_id = v.job_id AND o.status = 'Done' AND (o.date, o.position, o.created_at) > (v.date, v.position, v.created_at)) AS is_last
       FROM visit v WHERE v.id = ? AND v.business_id = :business`,
    )
    .bind(visit.id)
    .first<{ report_id: string | null; job_moved: number; is_last: number }>())!;
  if (visit.result && !(await moveJob(c, { ...visit, result: visit.result, jobMoved: v.job_moved === 1 }))) return false;

  const lines: string[] = [];
  const changed = (word: string, was: string | null, is: string | null) => was !== is && lines.push(`${word}: ${was ?? "none"} → ${is ?? "none"}`);
  const inWords = (parts: Part[], wrong: ReportForm["arrived"]) => [...parts.map(partText), ...wrong.map((o) => `${o.description} was the wrong part`)].sort().join("; ") || null;
  changed("Result", visit.result, report.result);
  changed("Report", visit.workNotes, report.workNotes);
  changed(
    "Parts needed",
    inWords(visit.partsNeeded, visit.arrived.filter((o) => o.wrong)),
    inWords([...visit.partsNeeded.filter((p) => p.ordered), ...report.needed], visit.arrived.filter((o) => o.ordered || report.wrong.includes(o.id))),
  );

  const [update] = await db.batch([
    db.prepare("UPDATE visit SET result = ?, work_notes = ? WHERE id = ? AND status = 'Done' AND business_id = :business").bind(report.result, report.workNotes, visit.id),
    ...(lines.length ? [jobNote(c, visit.jobId, "visit", [`${visit.technicianName}'s report of ${describeDay(visit.date)} was corrected`, ...lines].join("\n"), "changes() > 0")] : []),
    // What was needed and isn't ordered yet, and what was fitted because the Visit was finished. Both are worked out again.
    db.prepare("DELETE FROM visit_part WHERE visit_id = ? AND ((kind = 'needed' AND part_order_id IS NULL) OR (kind = 'used' AND part_order_id IS NOT NULL)) AND business_id = :business").bind(visit.id),
    ...(await rest(c, visit, v.report_id, crypto.randomUUID(), report)),
  ]);
  if ((update?.meta.changes ?? 0) === 0) return false;
  if (visit.result && visit.result !== report.result && v.is_last === 1) await applyJobEvent(c, visit.jobId, { type: "reportCorrected", from: visit.result, result: report.result });
  return true;
}
