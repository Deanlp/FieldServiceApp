import { copiedJob, copiedVisit, doingStatus, STAGES, type CopiedJob, type CopiedVisit } from "../domain/bigin-job";
import type { BiginRecord } from "../domain/bigin-record";
import type { JobStatus } from "../domain/job-lifecycle";
import { FIRST_OWN_NUMBER, jobRef } from "../domain/job-number";
import type { BusinessDb } from "./business";
import { sha256Hex } from "./crypto";
import { capeTownDate } from "./my";

/**
 * Copies jobs and visits from Bigin (ADR 0016), as part of the run in bigin-copy.ts.
 *
 * This is the one place besides `applyJobEvent` that writes a Job's status: a copied job is wherever Bigin says
 * it is. Nothing hears about it, so nothing is sent or looked up because of a copied job.
 * Every write leaves a job alone once somebody works on it here (`job_bigin.here_at`), also when that happens halfway.
 */

export type Reason =
  | "two_matches" | "match" | "check_number" | "no_name"
  | "no_job_number" | "number_twice" | "no_contact" | "unknown_stage" | "unknown_partner" | "job_deleted" | "no_job" | "unknown_technician";
/** Something a person should look at. */
export interface Note {
  biginId: string;
  name: string;
  reason: Reason;
  detail: string;
}
/** What has to happen for one page from Bigin. */
export interface Plan {
  /** The Bigin ids it is about, each once. */
  read: string[];
  count: Partial<Record<"added" | "changed" | "linked" | "same" | "skipped" | "removed", number>>;
  notes: Note[];
  /** The highest job number on it, also on a job that is left out. */
  highest?: number;
  writes: D1PreparedStatement[];
}

export const json = (values: unknown[]) => JSON.stringify(values);

/** Rows for `json_each(?)`, so that a page of any size takes a few queries. Split, because one value may be at most 2 MB. */
export function* inGroups(rows: unknown[]): Generator<string> {
  let group: string[] = [];
  let size = 0;
  for (const row of rows) {
    const text = JSON.stringify(row);
    if (size + text.length > 400_000 && group.length > 0) {
      yield `[${group.join(",")}]`;
      [group, size] = [[], 0];
    }
    group.push(text);
    size += text.length;
  }
  if (group.length > 0) yield `[${group.join(",")}]`;
}

/** Who made the copied jobs and visits: "Bigin copy". Made with the first of them. Nobody can sign in as it. */
export const copier = (db: BusinessDb) => `bigin-copy:${db.businessId}`;
export const makeCopier = (db: BusinessDb, now: number) =>
  db
    .prepare("INSERT OR IGNORE INTO app_user (id, business_id, name, email, role, is_owner, active, is_system, created_at) VALUES (?, :business, 'Bigin copy', ?, 'office', 0, 0, 1, ?)")
    .bind(copier(db), `bigin-copy@${db.businessId}.invalid`, now);

/** Reasons for which a check says that a record would be left out. */
const LEFT_OUT = "('two_matches', 'no_job_number', 'number_twice', 'no_contact', 'unknown_stage')";
/** Records that a check has read and wouldn't leave out. Takes a list of Bigin ids. */
const wouldBeHere = (db: BusinessDb, modules: string, ids: string) =>
  db
    .prepare(
      `SELECT s.bigin_id FROM bigin_seen s WHERE s.business_id = :business AND s.module IN ${modules} AND s.key IN (SELECT 'id:' || value FROM json_each(?))
         AND NOT EXISTS (SELECT 1 FROM bigin_note n WHERE n.business_id = :business AND n.trial = 1 AND n.module = s.module AND n.bigin_id = s.bigin_id AND n.reason IN ${LEFT_OUT})`,
    )
    .bind(ids);
/** What a check has read before: its Bigin ids, or the job numbers. */
const seenBefore = (db: BusinessDb, module: string, kind: "id" | "number", values: string) =>
  db.prepare("SELECT key, bigin_id FROM bigin_seen WHERE business_id = :business AND module = ? AND key IN (SELECT ? || value FROM json_each(?))").bind(module, `${kind}:`, values);
const remember = (db: BusinessDb, module: string, rows: { key: string; biginId: string }[]) =>
  [...inGroups(rows)].map((group) =>
    db.prepare("INSERT OR IGNORE INTO bigin_seen (business_id, module, key, bigin_id, name) SELECT :business, ?, value->>'key', value->>'biginId', '' FROM json_each(?)").bind(module, group),
  );

/** The word on our list that Bigin's word stands for: "Other" when it isn't there, with a note of what Bigin said. */
function onList(list: string[], word: string, what: string): { value: string; note: string | null } {
  const match = list.find((v) => v.toLowerCase() === word.toLowerCase());
  return match ? { value: match, note: null } : { value: "Other", note: `${what} in Bigin: ${word}` };
}

type Rows<T extends object[]> = { [K in keyof T]: D1Result<T[K]> };

export async function planJobs(db: BusinessDb, trial: boolean, records: BiginRecord[], now: number): Promise<Plan> {
  const jobs = records.map(copiedJob);
  const ids = json(jobs.map((j) => j.biginId));
  const people = json(jobs.flatMap((j) => j.contactBiginId ?? []));
  const companies = json(jobs.flatMap((j) => j.companyBiginId ?? []));
  const numbers = json(jobs.flatMap((j) => j.number ?? []));
  const [links, holders, contacts, partners, lists] = (await db.batch([
    db
      .prepare(
        `SELECT b.bigin_id, b.job_id, b.hash, b.here_at, EXISTS (SELECT 1 FROM visit v WHERE v.job_id = b.job_id AND v.status != 'Done') AS planned
         FROM job_bigin b WHERE b.business_id = :business AND b.bigin_id IN (SELECT value FROM json_each(?))`,
      )
      .bind(ids),
    db.prepare("SELECT id, number FROM job WHERE business_id = :business AND number IN (SELECT value FROM json_each(?))").bind(numbers),
    db
      .prepare(
        `SELECT b.bigin_id, b.contact_id, a.line, a.suburb FROM contact_bigin b LEFT JOIN contact_address a ON a.contact_id = b.contact_id AND a.position = 0
         WHERE b.business_id = :business AND ((b.module = 'Contacts' AND b.bigin_id IN (SELECT value FROM json_each(?))) OR (b.module = 'Accounts' AND b.bigin_id IN (SELECT value FROM json_each(?))))`,
      )
      .bind(people, companies),
    db.prepare("SELECT id, name FROM partner WHERE business_id = :business"),
    db.prepare("SELECT list, value FROM picklist_item WHERE business_id = :business AND list IN ('appliance_type', 'brand')"),
  ])) as Rows<
    [
      { bigin_id: string; job_id: string; hash: string; here_at: number | null; planned: number }, { id: string; number: number },
      { bigin_id: string; contact_id: string; line: string | null; suburb: string | null }, { id: string; name: string }, { list: string; value: string },
    ]
  >;
  const linkOf = new Map(links.results.map((l) => [l.bigin_id, l]));
  const contactOf = new Map(contacts.results.map((c) => [c.bigin_id, c]));
  const partnerOf = new Map(partners.results.map((p) => [p.name.trim().toLowerCase(), p.id]));
  const list = (name: string) => lists.results.filter((l) => l.list === name).map((l) => l.value);
  const [types, makes] = [list("appliance_type"), list("brand")];
  /** Which job has a number: the id of a job that is here, or the Bigin id of one that this page or this check brings. */
  const holderOf = new Map(holders.results.map((h) => [h.number, h.id]));
  const done = new Set<string>();
  if (trial) {
    const [read, numbersRead, contactsRead] = (await db.batch([
      seenBefore(db, "Pipelines", "id", ids), seenBefore(db, "Pipelines", "number", numbers), wouldBeHere(db, "('Accounts', 'Contacts')", json([...JSON.parse(people), ...JSON.parse(companies)])),
    ])) as Rows<[{ bigin_id: string }, { key: string; bigin_id: string }, { bigin_id: string }]>;
    for (const r of read.results) done.add(r.bigin_id);
    for (const r of numbersRead.results) holderOf.set(Number(r.key.slice("number:".length)), r.bigin_id);
    for (const r of contactsRead.results) if (!contactOf.has(r.bigin_id)) contactOf.set(r.bigin_id, { bigin_id: r.bigin_id, contact_id: "new", line: null, suburb: null });
  }

  const count = { added: 0, changed: 0, same: 0, skipped: 0 };
  const notes: Note[] = [];
  const read: CopiedJob[] = [];
  const save: Record<string, unknown>[] = [];
  for (const j of jobs) {
    if (done.has(j.biginId)) continue;
    done.add(j.biginId);
    read.push(j);
    const link = linkOf.get(j.biginId);
    if (link?.here_at) {
      count.same++;
      continue;
    }
    const note = (reason: Reason, detail: string) => notes.push({ biginId: j.biginId, name: j.name, reason, detail });
    const leaveOut = (reason: Reason, detail: string) => {
      count.skipped++;
      note(reason, detail);
    };
    const stage = Object.hasOwn(STAGES, j.stage) ? STAGES[j.stage]! : null;
    if (!stage) {
      leaveOut("unknown_stage", j.stage || "No stage");
      continue;
    }
    if (j.number === null) {
      leaveOut("no_job_number", "");
      continue;
    }
    const holder = holderOf.get(j.number);
    if (holder !== undefined && holder !== link?.job_id && holder !== j.biginId) {
      leaveOut("number_twice", jobRef(j.number));
      continue;
    }
    // Bigin has one contact on a job: the person, or a company when there is no person.
    const contact = contactOf.get(j.contactBiginId ?? j.companyBiginId ?? "");
    if (!contact) {
      leaveOut("no_contact", j.contactName);
      continue;
    }
    holderOf.set(j.number, link?.job_id ?? j.biginId);
    const partnerId = partnerOf.get(j.partner.toLowerCase()) ?? null;
    if (j.partner && !partnerId) note("unknown_partner", j.partner);
    const type = j.type ? onList(types, j.type, "Type") : { value: "Other", note: null };
    const make = j.make ? onList(makes, j.make, "Make") : { value: null, note: null };

    // Everything that decides what the job looks like here, so that a partner or a make that was added since counts as a change.
    const { name: _, contactName: __, ...bigin } = j;
    const hash = await sha256Hex(json([bigin, contact.contact_id, partnerId, type.value, make.value]));
    if (link?.hash === hash) {
      count.same++;
      continue;
    }
    count[link ? "changed" : "added"]++;
    save.push({
      jobId: link?.job_id ?? crypto.randomUUID(), isNew: !link, eventId: crypto.randomUUID(), biginId: j.biginId, hash,
      number: j.number, status: stage.status === "Doing" ? doingStatus(link?.planned === 1) : stage.status, reason: stage.reason ?? null, inWorkshop: stage.inWorkshop ? 1 : 0,
      customerId: contact.contact_id, line: contact.line ?? "", suburb: contact.suburb ?? "", partnerId, reference: j.reference, warranty: j.warranty ? 1 : 0,
      type: type.value, make: make.value, model: j.model, serial: j.serial, problem: j.problem, createdAt: j.createdAt ?? now,
      stage: j.stage, partStatus: stage.part ?? null, serviceReport: j.serviceReport, note: [type.note, make.note].filter(Boolean).join("\n") || null,
    });
  }

  const readIds = read.map((j) => j.biginId);
  const highest = Math.max(0, ...jobs.flatMap((j) => (j.number !== null && j.number < FIRST_OWN_NUMBER ? [j.number] : [])));
  if (!trial) return { read: readIds, count, notes, highest, writes: saveJobs(db, save, now) };
  const keys = read.flatMap((j) => [{ key: `id:${j.biginId}`, biginId: j.biginId }, ...(j.number !== null && holderOf.get(j.number) === j.biginId ? [{ key: `number:${j.number}`, biginId: j.biginId }] : [])]);
  return { read: readIds, count, notes, writes: remember(db, "Pipelines", keys) };
}

/** Until the switch Bigin is right wherever the two differ (ADR 0006), except on a job that is worked on here. */
function saveJobs(db: BusinessDb, jobs: Record<string, unknown>[], now: number): D1PreparedStatement[] {
  if (jobs.length === 0) return [];
  const notHere = "NOT EXISTS (SELECT 1 FROM job_bigin h WHERE h.job_id = job.id AND h.here_at IS NOT NULL)";
  // The long texts go in once. The rest of the queries get what they need of each job, which is little.
  const small = json(jobs.map(({ jobId, isNew, eventId, status, reason, partStatus }) => ({ jobId, isNew, eventId, status, reason, partStatus })));
  const links = jobs.map(({ jobId, biginId, stage, serviceReport, note, hash }) => ({ jobId, biginId, stage, serviceReport, note, hash }));
  return [
    makeCopier(db, now),
    // Before the status changes, because the history says where the job came from.
    db
      .prepare(
        `INSERT INTO job_event (id, job_id, at, by_user, kind, from_status, to_status, outcome)
         SELECT value->>'eventId', job.id, ?, ?, 'status', job.status, value->>'status', value->>'reason'
         FROM json_each(?) JOIN job ON job.id = value->>'jobId' WHERE job.business_id = :business AND job.status != value->>'status' AND ${notHere}`,
      )
      .bind(now, copier(db), small),
    ...[...inGroups(jobs)].map((group) =>
      db
        .prepare(
          `INSERT INTO job (id, business_id, number, status, customer_id, payer_id, partner_id, service_line, service_suburb, partner_reference, warranty,
             appliance_type, brand, model, serial_number, reported_fault, outcome, in_workshop, created_at, created_by)
           SELECT value->>'jobId', :business, value->>'number', value->>'status', value->>'customerId', value->>'customerId', value->>'partnerId', value->>'line', value->>'suburb', value->>'reference', value->>'warranty',
             value->>'type', value->>'make', value->>'model', value->>'serial', value->>'problem', value->>'reason', value->>'inWorkshop', value->>'createdAt', ? FROM json_each(?) WHERE true
           ON CONFLICT (id) DO UPDATE SET number = excluded.number, status = excluded.status, customer_id = excluded.customer_id, payer_id = excluded.payer_id, partner_id = excluded.partner_id,
             service_line = CASE WHEN excluded.status = 'Closed' THEN job.service_line ELSE excluded.service_line END,
             service_suburb = CASE WHEN excluded.status = 'Closed' THEN job.service_suburb ELSE excluded.service_suburb END,
             partner_reference = excluded.partner_reference, warranty = excluded.warranty, appliance_type = excluded.appliance_type, brand = excluded.brand, model = excluded.model,
             serial_number = excluded.serial_number, reported_fault = excluded.reported_fault, outcome = excluded.outcome, in_workshop = excluded.in_workshop,
             closed_on = CASE WHEN excluded.status != 'Closed' THEN NULL WHEN job.status = 'Closed' THEN job.closed_on ELSE ? END
           WHERE ${notHere}`,
        )
        .bind(copier(db), group, capeTownDate(now)), // Bigin doesn't say when a job was closed, so only one that closes from now on gets a day
    ),
    db
      .prepare(
        `INSERT INTO job_event (id, job_id, at, by_user, kind, from_status, to_status, outcome, note)
         SELECT value->>'eventId', value->>'jobId', ?, ?, 'status', NULL, value->>'status', value->>'reason', 'Copied from Bigin' FROM json_each(?) WHERE value->>'isNew'`,
      )
      .bind(now, copier(db), small),
    ...[...inGroups(links)].map((group) =>
      db
        .prepare(
          `INSERT INTO job_bigin (job_id, business_id, bigin_id, stage, service_report, note, hash, copied_at)
           SELECT value->>'jobId', :business, value->>'biginId', value->>'stage', value->>'serviceReport', value->>'note', value->>'hash', ? FROM json_each(?) WHERE true
           ON CONFLICT (job_id) DO UPDATE SET stage = excluded.stage, service_report = excluded.service_report, note = excluded.note,
             hash = excluded.hash, copied_at = excluded.copied_at WHERE job_bigin.here_at IS NULL`,
        )
        .bind(now, group),
    ),
    ...savePart(db, small, now),
  ];
}

/** Bigin says only that a job has parts, not which, so that is one part, which follows Bigin until the job is worked on here. */
function savePart(db: BusinessDb, jobs: string, now: number): D1PreparedStatement[] {
  const copied = "json_each(?) JOIN job_bigin b ON b.job_id = value->>'jobId' AND b.here_at IS NULL";
  return [
    db.prepare(`DELETE FROM part WHERE business_id = :business AND id IN (SELECT 'bigin-' || b.job_id FROM ${copied} WHERE value->>'partStatus' IS NULL)`).bind(jobs),
    db
      .prepare(
        `INSERT INTO part (id, business_id, job_id, status, part_number, description, quantity)
         SELECT 'bigin-' || b.job_id, :business, b.job_id, value->>'partStatus', '', 'Parts from Bigin', 1 FROM ${copied} WHERE value->>'partStatus' IS NOT NULL
         ON CONFLICT (id) DO UPDATE SET status = excluded.status`,
      )
      .bind(jobs),
    db
      .prepare(
        `INSERT INTO part_event (id, business_id, part_id, at, by_user, status) SELECT p.id || '-' || ?, :business, p.id, ?, ?, p.status FROM ${copied} JOIN part p ON p.id = 'bigin-' || b.job_id
         WHERE p.business_id = :business AND p.status IS NOT (SELECT status FROM part_event WHERE part_id = p.id ORDER BY rowid DESC LIMIT 1)`,
      )
      .bind(now, now, copier(db), jobs),
  ];
}

export async function planVisits(db: BusinessDb, trial: boolean, records: BiginRecord[], now: number): Promise<Plan> {
  const visits = records.map(copiedVisit);
  const ids = json(visits.map((v) => v.biginId));
  const jobIds = json(visits.flatMap((v) => v.jobBiginId ?? []));
  const [links, jobs, users, ...rest] = (await db.batch([
    db
      .prepare(
        `SELECT b.bigin_id, b.visit_id, b.hash, j.here_at FROM visit_bigin b JOIN visit v ON v.id = b.visit_id LEFT JOIN job_bigin j ON j.job_id = v.job_id
         WHERE b.business_id = :business AND b.bigin_id IN (SELECT value FROM json_each(?))`,
      )
      .bind(ids),
    db.prepare("SELECT bigin_id, job_id, here_at FROM job_bigin WHERE business_id = :business AND bigin_id IN (SELECT value FROM json_each(?))").bind(jobIds),
    db.prepare("SELECT id, lower(email) AS email FROM app_user WHERE business_id = :business AND is_system = 0"),
    ...(trial ? [seenBefore(db, "Events", "id", ids), wouldBeHere(db, "('Pipelines')", jobIds)] : []),
  ])) as Rows<
    [
      { bigin_id: string; visit_id: string; hash: string; here_at: number | null }, { bigin_id: string; job_id: string; here_at: number | null }, { id: string; email: string },
      { bigin_id: string }, { bigin_id: string },
    ]
  >;
  const linkOf = new Map(links.results.map((l) => [l.bigin_id, l]));
  const jobOf = new Map(jobs.results.map((j) => [j.bigin_id, j]));
  const userOf = new Map(users.results.map((u) => [u.email, u.id]));
  const done = new Set<string>();
  if (trial) {
    const [read, jobsRead] = rest as Rows<[{ bigin_id: string }, { bigin_id: string }]>;
    for (const r of read.results) done.add(r.bigin_id);
    for (const r of jobsRead.results) if (!jobOf.has(r.bigin_id)) jobOf.set(r.bigin_id, { bigin_id: r.bigin_id, job_id: "new", here_at: null });
  }

  const count = { added: 0, changed: 0, same: 0, skipped: 0 };
  const notes: Note[] = [];
  const read: CopiedVisit[] = [];
  const save: Record<string, unknown>[] = [];
  for (const v of visits) {
    if (done.has(v.biginId)) continue;
    done.add(v.biginId);
    read.push(v);
    const link = linkOf.get(v.biginId);
    const job = jobOf.get(v.jobBiginId ?? "");
    if (link?.here_at || job?.here_at) {
      count.same++;
      continue;
    }
    const note = (reason: Reason, detail: string) => notes.push({ biginId: v.biginId, name: v.name, reason, detail });
    if (!job || !v.date) {
      count.skipped++;
      note("no_job", v.date ?? "No day");
      continue;
    }
    const technicianId = userOf.get(v.owner.email) ?? null;
    if (!technicianId) note("unknown_technician", v.owner.name);
    const { name: _, ...bigin } = v;
    const hash = await sha256Hex(json([bigin, job.job_id, technicianId]));
    if (link?.hash === hash) {
      count.same++;
      continue;
    }
    count[link ? "changed" : "added"]++;
    save.push({
      visitId: link?.visit_id ?? crypto.randomUUID(), biginId: v.biginId, hash, jobId: job.job_id, technicianId: technicianId ?? copier(db), technicianName: technicianId ? null : v.owner.name,
      date: v.date, status: v.done ? "Done" : "Planned", notes: v.notes,
    });
  }
  const readIds = read.map((v) => v.biginId);
  return { read: readIds, count, notes, writes: trial ? remember(db, "Events", readIds.map((id) => ({ key: `id:${id}`, biginId: id }))) : saveVisits(db, save, now) };
}

function saveVisits(db: BusinessDb, visits: Record<string, unknown>[], now: number): D1PreparedStatement[] {
  if (visits.length === 0) return [];
  /** Neither the job it is on nor the one it moves to is worked on here. */
  const notHere = (...jobIds: string[]) => `NOT EXISTS (SELECT 1 FROM job_bigin h WHERE h.job_id IN (${jobIds.join(", ")}) AND h.here_at IS NOT NULL)`;
  const links = json(visits.map(({ visitId, biginId, technicianName, hash }) => ({ visitId, biginId, technicianName, hash })));
  return [
    makeCopier(db, now),
    ...[...inGroups(visits)].map((group) =>
      db
        .prepare(
          `INSERT INTO visit (id, business_id, job_id, technician_id, date, start_time, duration_minutes, position, status, work_notes, created_at, created_by)
           SELECT value->>'visitId', :business, value->>'jobId', value->>'technicianId', value->>'date', '', 0,
             (SELECT COALESCE(MAX(position), 0) + 1 FROM visit WHERE technician_id = value->>'technicianId' AND date = value->>'date'), value->>'status', value->>'notes', ?, ? FROM json_each(?) WHERE ${notHere("value->>'jobId'")}
           ON CONFLICT (id) DO UPDATE SET job_id = excluded.job_id, technician_id = excluded.technician_id, date = excluded.date, status = excluded.status, work_notes = excluded.work_notes,
             position = iif(visit.technician_id = excluded.technician_id AND visit.date = excluded.date, visit.position, excluded.position)
           WHERE ${notHere("visit.job_id", "excluded.job_id")}`,
        )
        .bind(now, copier(db), group),
    ),
    db
      .prepare(
        `INSERT INTO visit_bigin (visit_id, business_id, bigin_id, technician_name, hash, copied_at)
         SELECT value->>'visitId', :business, value->>'biginId', value->>'technicianName', value->>'hash', ? FROM json_each(?) JOIN visit ON visit.id = value->>'visitId' WHERE ${notHere("visit.job_id")}
         ON CONFLICT (visit_id) DO UPDATE SET technician_name = excluded.technician_name, hash = excluded.hash, copied_at = excluded.copied_at`,
      )
      .bind(now, links),
    // The photos of a visit go with it when somebody puts it on another job in Bigin.
    db
      .prepare(
        `UPDATE photo SET job_id = (SELECT job_id FROM visit WHERE id = photo.visit_id)
         WHERE business_id = :business AND visit_id IN (SELECT value->>'visitId' FROM json_each(?)) AND job_id != (SELECT job_id FROM visit WHERE id = photo.visit_id)`,
      )
      .bind(links),
  ];
}

/** At the end of a pass: a job in "Doing" is In progress while one of its visits is still to come, whichever of the two was copied first. */
export function settleDoing(db: BusinessDb, now: number): D1PreparedStatement[] {
  const next = "CASE WHEN EXISTS (SELECT 1 FROM visit v WHERE v.job_id = job.id AND v.status != 'Done') THEN 'In progress' ELSE 'To book' END";
  const moved = `job.business_id = :business AND job.id IN (SELECT job_id FROM job_bigin WHERE business_id = :business AND stage = 'Doing' AND here_at IS NULL) AND job.status != ${next}`;
  return [
    db.prepare(`INSERT INTO job_event (id, job_id, at, by_user, kind, from_status, to_status) SELECT lower(hex(randomblob(16))), id, ?, ?, 'status', status, ${next} FROM job WHERE ${moved}`).bind(now, copier(db)),
    db.prepare(`UPDATE job SET status = ${next} WHERE ${moved}`),
  ];
}

/** A visit that was deleted in Bigin is taken off here too, so that nobody drives to it. */
export async function planDeletedVisits(db: BusinessDb, deleted: string[]): Promise<Plan> {
  const gone = `SELECT b.visit_id FROM visit_bigin b JOIN visit v ON v.id = b.visit_id JOIN job_bigin j ON j.job_id = v.job_id
    WHERE b.business_id = :business AND b.bigin_id IN (SELECT value FROM json_each(?)) AND j.here_at IS NULL`;
  const { results } = await db.prepare(gone).bind(json(deleted)).all();
  return {
    read: deleted,
    count: { removed: results.length },
    notes: [],
    writes:
      results.length === 0
        ? []
        : [
            // Its photos, and what happened to its parts, stay on the job.
            ...["photo", "part_event"].map((table) => db.prepare(`UPDATE ${table} SET visit_id = NULL WHERE business_id = :business AND visit_id IN (${gone})`).bind(json(deleted))),
            db.prepare(`DELETE FROM visit WHERE business_id = :business AND id IN (${gone})`).bind(json(deleted)),
          ],
  };
}

/** A job that was deleted in Bigin stays here, because it may have been a mistake: a person has to say what happens to it. */
export async function planDeletedJobs(db: BusinessDb, deleted: string[]): Promise<Plan> {
  const { results } = await db
    .prepare("SELECT b.bigin_id, j.number, j.status FROM job_bigin b JOIN job j ON j.id = b.job_id WHERE b.business_id = :business AND b.bigin_id IN (SELECT value FROM json_each(?)) AND b.here_at IS NULL")
    .bind(json(deleted))
    .all<{ bigin_id: string; number: number; status: JobStatus }>();
  return { read: deleted, count: {}, notes: results.map((j) => ({ biginId: j.bigin_id, name: jobRef(j.number), reason: "job_deleted", detail: j.status })), writes: [] };
}
