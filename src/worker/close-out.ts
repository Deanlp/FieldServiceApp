import { isVisitResult, type VisitResult } from "../domain/job-lifecycle";
import type { PartStatus } from "../domain/part-status";
import { partText } from "../domain/part-text";
import type { BusinessDb } from "./business";
import { selectByIds } from "./by-ids";
import { applyJobEvent, jobNote, text, upper, type Ctx } from "./jobs";
import { onItemList } from "./ledger";
import { photosOf, type Photo } from "./photos";
import { TECHNICIAN_NAME } from "./sql";
import { atTheEnd, describeDay } from "./visits";

/** Nothing happened to the part after event `e`. */
const IS_LAST = "NOT EXISTS (SELECT 1 FROM part_event l WHERE l.part_id = e.part_id AND l.rowid > e.rowid)";

export interface Part {
  /** Empty when the Technician didn't know it. */
  partNumber: string;
  description: string;
  quantity: number;
  /** Set when the part was picked from the Zoho Books item list. */
  itemId?: string;
  /** Needed again, because the one that arrived was the wrong part. */
  wrong?: true;
}

export interface CloseOut {
  /** Null until the report is in, and for a Visit from Bigin. */
  result: VisitResult | null;
  workNotes: string | null;
  partsUsed: Part[];
  partsNeeded: Part[];
}

/** What was recorded on each Visit: how it ended, work notes, and the parts that it fitted and needed. */
export async function closeOutsFor(db: BusinessDb, visitIds: string[]): Promise<Map<string, CloseOut>> {
  const out = new Map<string, CloseOut>(visitIds.map((id) => [id, { result: null, workNotes: null, partsUsed: [], partsNeeded: [] }]));
  if (visitIds.length === 0) return out;
  type PartRow = { visit_id: string; status: "Needed" | "Fitted"; part_number: string; description: string; quantity: number; wrong: number };
  const [notes, parts] = await selectByIds<[{ id: string; result: VisitResult | null; work_notes: string | null }[], PartRow[]]>(
    db,
    visitIds,
    "SELECT id, result, work_notes FROM visit WHERE id IN (:ids) AND business_id = :business",
    "SELECT e.visit_id, e.status, e.wrong, p.part_number, p.description, p.quantity FROM part_event e JOIN part p ON p.id = e.part_id WHERE e.visit_id IN (:ids) AND e.business_id = :business ORDER BY e.wrong, e.rowid",
  );
  for (const n of notes) Object.assign(out.get(n.id)!, { result: n.result, workNotes: n.work_notes });
  for (const p of parts) {
    const part: Part = { partNumber: p.part_number, description: p.description, quantity: p.quantity, ...(p.wrong === 1 && { wrong: true as const }) };
    out.get(p.visit_id)![p.status === "Fitted" ? "partsUsed" : "partsNeeded"].push(part);
  }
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
  /** What this report said is needed. Once the Office went on with a part, it is `settled`: the report can't take it back. */
  partsNeeded: (Part & { status: PartStatus; settled: boolean })[];
  /** The parts that had arrived for this Visit. */
  arrived: { id: string; partNumber: string; description: string; wrong: boolean; settled: boolean }[];
  /** Everything on the Job, so that a rating plate from an earlier Visit isn't photographed again. */
  photos: Photo[];
  showsReleaseForm: boolean;
}

export async function reportForm(db: BusinessDb, visitId: string, userId: string): Promise<ReportForm | null> {
  const [visits, needed, arrived] = await db.batch<any>([
    db
      .prepare(
        `SELECT v.id, v.job_id, v.date, v.status, v.result, v.work_notes, ${TECHNICIAN_NAME} AS technician_name, j.number, j.appliance_type, j.brand, j.model, j.serial_number, cu.name AS customer_name, pt.shows_release_form,
           EXISTS (SELECT 1 FROM job_bigin WHERE job_id = j.id AND here_at IS NULL) AS from_bigin
         FROM visit v JOIN job j ON j.id = v.job_id JOIN contact cu ON cu.id = j.customer_id JOIN app_user u ON u.id = v.technician_id LEFT JOIN partner pt ON pt.id = j.partner_id WHERE v.id = ? AND v.business_id = :business`,
      )
      .bind(visitId),
    db
      .prepare(`SELECT p.part_number, p.description, p.quantity, p.status, NOT ${IS_LAST} AS settled FROM part_event e JOIN part p ON p.id = e.part_id WHERE e.visit_id = ? AND e.status = 'Needed' AND e.wrong = 0 AND e.business_id = :business ORDER BY e.rowid`)
      .bind(visitId),
    // What is here now, and what this Visit already said something about.
    db
      .prepare(
        `SELECT p.id, p.part_number, p.description, COALESCE(e.wrong, 0) AS wrong, COALESCE(e.wrong = 1 AND NOT ${IS_LAST}, 0) AS settled
         FROM part p JOIN visit v ON v.job_id = p.job_id LEFT JOIN part_event e ON e.part_id = p.id AND e.visit_id = v.id AND (e.wrong = 1 OR e.status = 'Fitted')
         WHERE v.id = ? AND (p.status = 'Arrived' OR e.wrong = 1 OR (e.status = 'Fitted' AND EXISTS (SELECT 1 FROM part_event f WHERE f.part_id = p.id AND f.status = 'Arrived'))) AND p.business_id = :business
         GROUP BY p.id ORDER BY p.rowid`,
      )
      .bind(visitId),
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
    partsNeeded: needed!.results.map((p) => ({ partNumber: p.part_number, description: p.description, quantity: p.quantity, status: p.status, settled: p.settled === 1 })),
    arrived: arrived!.results.map((o) => ({ id: o.id, partNumber: o.part_number, description: o.description, wrong: o.wrong === 1, settled: o.settled === 1 })),
    photos: await photosOf(db, v.job_id, userId),
    showsReleaseForm: v.shows_release_form === 1,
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
  /** The ids of parts that turned out to be the wrong one. */
  wrong: string[];
}

/** `already`: the parts of this report that the Office went on with, and that stay on it. */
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
  if (forParts && needed.length + wrong.length === 0 && !already?.partsNeeded.some((p) => p.settled) && !already?.arrived.some((o) => o.settled)) fail("parts_required");
  return {
    result: b.result,
    workNotes,
    ...("model" in b && { model: short(b.model) }),
    ...("serialNumber" in b && { serialNumber: short(b.serialNumber) }),
    needed,
    wrong,
  };
}

/** Everything of a report that isn't on the Visit itself. It is saved only when the Visit was, in the same batch before it. */
async function rest(c: Ctx, visit: { id: string; jobId: string }, reportId: string | null, saveId: string, report: Report): Promise<D1PreparedStatement[]> {
  const db = c.var.db;
  const now = c.var.deps.clock.now();
  const saved = "EXISTS (SELECT 1 FROM visit WHERE id = ? AND status = 'Done' AND report_id IS ? AND business_id = :business)";
  // Parts picked from the item list keep their link; an id that is no longer on the list is saved as a typed-in part.
  const items = await onItemList(db, c.var.deps.features.itemSearch ? report.needed.flatMap((p) => (p.itemId ? [p.itemId] : [])) : []);
  // The ids are worked out from the save, so that the same report twice at the same moment is still there once.
  const listed = report.needed.flatMap((p, i) => {
    const id = `${saveId}-needed-${i}`;
    return [
      db
        .prepare(`INSERT OR IGNORE INTO part (id, business_id, job_id, status, part_number, description, quantity, item_id) SELECT ?, :business, ?, 'Needed', ?, ?, ?, ? WHERE ${saved}`)
        .bind(id, visit.jobId, p.partNumber, p.description, p.quantity, p.itemId && items.has(p.itemId) ? p.itemId : null, visit.id, reportId),
      db.prepare("INSERT OR IGNORE INTO part_event (id, business_id, part_id, at, by_user, status, visit_id) SELECT id, :business, id, ?, ?, 'Needed', ? FROM part WHERE id = ? AND business_id = :business").bind(now, c.var.user.id, visit.id, id),
    ];
  });
  /** What this Visit says about parts that had arrived. One that somebody already said something else about is left alone. */
  const becomes = (status: "Fitted" | "Needed", which: string, ...values: string[]) => [
    db
      .prepare(
        `INSERT OR IGNORE INTO part_event (id, business_id, part_id, at, by_user, status, visit_id, wrong)
         SELECT ? || part.id, :business, part.id, ?, ?, ?, ?, ? FROM part WHERE part.job_id = ? AND part.status = 'Arrived' AND ${which} AND part.business_id = :business AND ${saved}`,
      )
      .bind(`${saveId}-${status}-`, now, c.var.user.id, status, visit.id, status === "Needed" ? 1 : 0, visit.jobId, ...values, visit.id, reportId),
    db.prepare("UPDATE part SET status = ? WHERE job_id = ? AND status = 'Arrived' AND EXISTS (SELECT 1 FROM part_event e WHERE e.id = ? || part.id) AND business_id = :business").bind(status, visit.jobId, `${saveId}-${status}-`),
  ];

  return [
    ...listed,
    ...(report.wrong.length > 0 ? becomes("Needed", "part.id IN (SELECT value FROM json_each(?))", JSON.stringify(report.wrong)) : []),
    ...(report.result === "Finished" ? becomes("Fitted", "1") : []),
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

/** Undoes what a report said about parts, where nobody went on from there, so that the corrected one can say it again. */
function takeBack(db: BusinessDb, visit: { id: string }, report: Report): D1PreparedStatement[] {
  // Still wrong is left as it is, with the note that the Office may have added.
  const undone = `e.visit_id = ? AND ${IS_LAST} AND ((e.status = 'Fitted' AND EXISTS (SELECT 1 FROM part_event a WHERE a.part_id = e.part_id AND a.status = 'Arrived')) OR (e.wrong = 1 AND e.part_id NOT IN (SELECT value FROM json_each(?))))`;
  const values = [visit.id, JSON.stringify(report.wrong)];
  return [
    db.prepare(`DELETE FROM part WHERE business_id = :business AND id IN (SELECT e.part_id FROM part_event e WHERE e.visit_id = ? AND e.status = 'Needed' AND e.wrong = 0 AND ${IS_LAST})`).bind(visit.id),
    db.prepare(`UPDATE part SET status = 'Arrived' WHERE business_id = :business AND id IN (SELECT e.part_id FROM part_event e WHERE ${undone})`).bind(...values),
    db.prepare(`DELETE FROM part_event WHERE business_id = :business AND id IN (SELECT e.id FROM part_event e WHERE ${undone})`).bind(...values),
  ];
}

/** The Office changes a report. Parts that it went on with stay on it. */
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
    inWords([...visit.partsNeeded.filter((p) => p.settled), ...report.needed], visit.arrived.filter((o) => o.settled || report.wrong.includes(o.id))),
  );

  const [update] = await db.batch([
    db.prepare("UPDATE visit SET result = ?, work_notes = ? WHERE id = ? AND status = 'Done' AND business_id = :business").bind(report.result, report.workNotes, visit.id),
    ...(lines.length ? [jobNote(c, visit.jobId, "visit", [`${visit.technicianName}'s report of ${describeDay(visit.date)} was corrected`, ...lines].join("\n"), "changes() > 0")] : []),
    ...takeBack(db, visit, report),
    ...(await rest(c, visit, v.report_id, crypto.randomUUID(), report)),
  ]);
  if ((update?.meta.changes ?? 0) === 0) return false;
  if (visit.result && visit.result !== report.result && v.is_last === 1) await applyJobEvent(c, visit.jobId, { type: "reportCorrected", from: visit.result, result: report.result });
  return true;
}
