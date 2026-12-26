import { Hono } from "hono";
import type { PersonFile } from "../domain/person-file";
import type { AppContext } from "./app";
import { requireOwner } from "./auth";
import { json } from "./bigin-jobs";
import type { BusinessDb } from "./business";
import { selectByIds } from "./by-ids";
import { loadContacts } from "./contacts";
import { AT_ONCE, deleteContacts, deleteJobs, held } from "./old-records";

/**
 * Everything about one person, for when they ask for it (#59, ADR 0031): to give them, or to delete. Only a person, because everything about
 * a partner's company would be all of its jobs.
 */

type JobRow = {
  id: string; number: number; status: string; created_at: number; closed_on: string | null; outcome: string | null; customer_id: string; payer_id: string; line: string; suburb: string; gate_code: string | null;
  type: string; brand: string | null; model: string | null; serial_number: string | null; purchase_date: string | null; problem: string; partner: string | null; partner_reference: string | null; payer_reference: string | null; report: string | null;
};
type OfJob<T> = T & { job_id: string };
type Rows = [
  JobRow[], OfJob<{ date: string; status: string; result: string | null; work_notes: string | null }>[], OfJob<{ description: string; part_number: string; quantity: number; status: string }>[],
  OfJob<{ kind: string; number: string }>[], OfJob<{ at: number; note: string }>[], OfJob<{ id: string; kind: string | null; added_at: number; content_type: string }>[], OfJob<{ id: string; name: string }>[],
];

const theirJobs = (db: BusinessDb, id: string) =>
  db
    .prepare(`SELECT id, status, EXISTS (SELECT 1 FROM job_bigin b WHERE b.job_id = job.id) AS bigin FROM job
       WHERE id IN (SELECT id FROM job WHERE business_id = :business AND customer_id = ?1 UNION SELECT id FROM job WHERE business_id = :business AND payer_id = ?1) ORDER BY number`)
    .bind(id)
    .all<{ id: string; status: string; bigin: number }>()
    .then((r) => r.results);

async function everythingAbout(db: BusinessDb, id: string): Promise<PersonFile | null> {
  const [contact] = await loadContacts(db, [id]);
  if (contact?.kind !== "person") return null;
  const ids = (await theirJobs(db, id)).map((j) => j.id);
  const [jobs, visits, parts, books, history, photos, files] = await selectByIds<Rows>(
    db,
    ids,
    `SELECT j.id, j.number, j.status, j.created_at, j.closed_on, j.outcome, j.customer_id, j.payer_id, j.service_line AS line, j.service_suburb AS suburb, j.gate_code, j.appliance_type AS type, j.brand, j.model, j.serial_number, j.purchase_date,
       j.reported_fault AS problem, p.name AS partner, j.partner_reference, j.payer_reference, b.service_report AS report
     FROM job j LEFT JOIN partner p ON p.id = j.partner_id LEFT JOIN job_bigin b ON b.job_id = j.id WHERE j.business_id = :business AND j.id IN (:ids) ORDER BY j.number`,
    "SELECT job_id, date, status, result, work_notes FROM visit WHERE business_id = :business AND job_id IN (:ids) ORDER BY date, position",
    "SELECT job_id, description, part_number, quantity, status FROM part WHERE business_id = :business AND job_id IN (:ids) ORDER BY rowid",
    "SELECT job_id, kind, number FROM book_number WHERE business_id = :business AND job_id IN (:ids) ORDER BY kind, number",
    "SELECT e.job_id, e.at, e.note FROM job_event e JOIN job j ON j.id = e.job_id WHERE j.business_id = :business AND e.job_id IN (:ids) AND e.note IS NOT NULL ORDER BY e.at, e.rowid",
    "SELECT job_id, id, kind, added_at, content_type FROM photo WHERE business_id = :business AND job_id IN (:ids) ORDER BY added_at",
    `SELECT l.job_id, f.bigin_id AS id, f.name FROM (SELECT job_id, bigin_id FROM job_bigin UNION ALL SELECT v.job_id, b.bigin_id FROM visit v JOIN visit_bigin b ON b.visit_id = v.id) l
       JOIN bigin_file f ON f.business_id = :business AND f.belongs_to = l.bigin_id WHERE l.job_id IN (:ids) AND f.state = 'saved' AND NOT EXISTS (SELECT 1 FROM photo WHERE id = 'bigin-' || f.bigin_id)`,
  );
  const [messages, changes, backup] = (await db.batch([
    db.prepare("SELECT j.number, m.opened_at AS at, m.to_phone AS phone, m.text FROM client_message m JOIN job j ON j.id = m.job_id WHERE m.contact_id = ? AND m.business_id = :business ORDER BY m.opened_at").bind(id),
    db.prepare("SELECT at, note FROM contact_event WHERE contact_id = ? AND business_id = :business ORDER BY at, rowid").bind(id),
    db.prepare("SELECT EXISTS (SELECT 1 FROM bigin_backup_list WHERE business_id = :business) AS yes"),
  ])) as [D1Result<PersonFile["messages"][number]>, D1Result<{ at: number; note: string }>, D1Result<{ yes: number }>];
  const of = <T extends { job_id: string }>(rows: T[], job: string) => rows.filter((r) => r.job_id === job).map(({ job_id: _, ...rest }) => rest);
  return {
    person: { name: contact.name, phones: contact.phones, email: contact.email, addresses: contact.addresses, notes: contact.notes, company: contact.company?.name ?? null },
    changes: changes.results,
    messages: messages.results,
    jobs: jobs.map((j) => ({
      id: j.id, number: j.number, status: j.status, createdAt: j.created_at, closedOn: j.closed_on, reason: j.outcome, address: [j.line, j.suburb].filter(Boolean).join(", "), gateCode: j.gate_code,
      isAtAddress: j.customer_id === id, pays: j.payer_id === id, appliance: [j.type, j.brand, j.model].filter(Boolean).join(", "), serialNumber: j.serial_number, purchaseDate: j.purchase_date, problem: j.problem,
      partner: [j.partner, j.partner_reference].filter(Boolean).join(" ") || null, reference: j.payer_id === id ? j.payer_reference : null, report: j.report,
      visits: of(visits, j.id).map((v) => ({ date: v.date, done: v.status === "Done", result: v.result, report: v.work_notes })),
      parts: of(parts, j.id).map((p) => ({ what: [p.description, p.part_number].filter(Boolean).join(", "), quantity: p.quantity, status: p.status })),
      books: of(books, j.id), history: of(history, j.id),
      photos: of(photos, j.id).map((p) => ({ id: p.id, kind: p.kind, at: p.added_at, type: p.content_type })), files: of(files, j.id),
    })),
    inBackup: backup.results[0]!.yes === 1,
  };
}

/** The whole name in what somebody wrote on another job, such as in the history of one that they are no longer on. A single first name is too common to look for. */
async function takeOutName(db: BusinessDb, name: string) {
  if (!/\S\s+\S/.test(name)) return;
  const PLACES = [
    ["job_event", "note", "job_id IN (SELECT id FROM job WHERE business_id = :business)"], ["client_message", "text", "business_id = :business"], ["todo", "what", "business_id = :business"],
    ["job", "reported_fault", "business_id = :business"], ["visit", "work_notes", "business_id = :business"],
  ] as const;
  const found = await db.batch<{ id: string; words: string }>(PLACES.map(([table, column, ours]) => db.prepare(`SELECT id, ${column} AS words FROM ${table} WHERE ${ours} AND instr(lower(${column}), lower(?)) > 0`).bind(name)));
  const whole = new RegExp(`(?<![\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "giu");
  const writes = PLACES.flatMap(([table, column, ours], i) => {
    const rows = found[i]!.results.map((r) => ({ id: r.id, words: r.words.replace(whole, "[…]") }));
    if (rows.length === 0) return [];
    return [db.prepare(`UPDATE ${table} SET ${column} = (SELECT value->>'words' FROM json_each(?1) WHERE value->>'id' = ${table}.id) WHERE ${ours} AND id IN (SELECT value->>'id' FROM json_each(?1))`).bind(json(rows))];
  });
  if (writes.length > 0) await db.batch(writes);
}

export function onePersonRoutes() {
  const r = new Hono<AppContext>();

  r.get("/:id/everything", requireOwner, async (c) => {
    const all = await everythingAbout(c.var.db, c.req.param("id"));
    return all ? c.json(all) : c.json({ error: "not_found" }, 404);
  });

  /**
   * Deletes a few of their jobs at a time, and the person in the last call, so the screen asks again until `gone`. `jobs` is how many the
   * screen thinks are left, so that a job that came in the meantime is seen first.
   */
  r.delete("/:id/everything", requireOwner, async (c) => {
    const { db, deps } = c.var;
    const id = c.req.param("id");
    const refuse = (error: string) => c.json({ error }, 409);
    const [person] = await loadContacts(db, [id]);
    if (!person) return c.json({ error: "not_found" }, 404);
    if (person.kind !== "person") return refuse("only_a_person");
    const [jobs, h, copied] = await Promise.all([theirJobs(db, id), held(db, deps.clock.now()), db.prepare("SELECT 1 FROM contact_bigin WHERE contact_id = ? AND business_id = :business").bind(id).first()]);
    const wait = h.all ?? (copied || jobs.some((j) => j.bigin === 1) ? h.bigin : null);
    if (wait) return refuse(wait);
    if (jobs.some((j) => j.status !== "Closed")) return refuse("open_jobs");
    const b = ((await c.req.json().catch(() => null)) ?? {}) as { jobs?: unknown };
    if (b.jobs !== jobs.length) return refuse("changed_meanwhile");
    if (jobs.length > 0) {
      await deleteJobs(db, c.env.PHOTOS, jobs.slice(0, AT_ONCE).map((j) => j.id), () => []);
      return c.json({ left: Math.max(0, jobs.length - AT_ONCE), gone: false });
    }
    // Messages to them on a job of somebody else, where they aren't on it any more.
    await db.prepare("DELETE FROM client_message WHERE contact_id = ? AND business_id = :business").bind(id).run();
    await takeOutName(db, person.name);
    await deleteContacts(db, c.env.PHOTOS, [id], []);
    return c.json({ left: 0, gone: true });
  });

  return r;
}
