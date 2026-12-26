import { Hono } from "hono";
import { FIRST_OWN_NUMBER } from "../domain/job-number";
import type { AppContext, Clock } from "./app";
import { requireOwner } from "./auth";
import { backupIsOpen, backupLists, countAll, fileKey, filesAreGone } from "./bigin-backup";
import { json } from "./bigin-jobs";
import { listKey } from "./book-links";
import type { BusinessDb } from "./business";
import { logProblem } from "./log";
import { capeTownDate } from "./my";
import { switchState } from "./switch";

/**
 * Deletes old photos, jobs and contacts, and in the end the backup of Bigin (#59, ADR 0031). What is deleted can't be brought back, so:
 *
 * - nothing is on a list before the owner has said how long to keep things;
 * - nothing on a list goes before the owner has approved that list, and nothing goes that isn't on it;
 * - whether it may still go is looked at once more, just before it goes. An open Job never does.
 *
 * The files go first and the records after that, together with their place on the list. So when it stops halfway, it does the same few again.
 */

/** How many years to keep each. Only suggestions, until the owner saves them. */
const SUGGESTED = { jobs: 5, photos: 2, backup: 1 };
type Years = typeof SUGGESTED;
const NAMES = Object.keys(SUGGESTED) as (keyof Years)[];
const MOST_YEARS = 30;
const setting = (name: keyof Years) => `keep_years:${name}`;

/** What goes at one time. The smallest Cloudflare plan allows 50 queries in a run. */
export const AT_ONCE = 20;
const FILES_AT_ONCE = 1000;
const BUSY_MS = 2 * 60_000;
const PAGE = 100;

type Kind = "photos" | "job" | "contact" | "backup";
const KINDS: Kind[] = ["photos", "job", "contact", "backup"];
interface List {
  id: string;
  made_at: number;
  jobs_before: string;
  photos_before: string;
  backup_before: string;
  approved_at: number | null;
  approved_by: string | null;
  last_error_at: number | null;
}

/** The same day so many years ago. A 29 February becomes the 28th, which keeps things a day longer. */
export const yearsBefore = (day: string, years: number) => `${Number(day.slice(0, 4)) - years}${day.slice(4) === "-02-29" ? "-02-28" : day.slice(4)}`;
const startOf = (day: string) => Date.parse(`${day}T00:00:00+02:00`);
const dayOf = (ms: string) => `date(${ms} / 1000, 'unixepoch', '+2 hours')`;

/** When a closed Job `j` was closed. Bigin doesn't say that of its jobs, so for those it is the last day on which something is known to have happened. */
const ENDED = `COALESCE(j.closed_on, MAX(${dayOf("j.created_at")}, COALESCE((SELECT MAX(date) FROM visit WHERE job_id = j.id), ''), COALESCE((SELECT ${dayOf("MAX(added_at)")} FROM photo WHERE job_id = j.id), '')))`;

/**
 * What has to stay for now. Until the switch the copy would bring back a record of Bigin that is deleted here, and for two days after it the
 * business can still go back. While the files come across, one that is deleted could be on its way.
 */
export async function held(db: BusinessDb, now: number) {
  const [s, copying] = await Promise.all([switchState(db, now), backupIsOpen(db)]);
  const bigin = !s.switched ? ("before_switch" as const) : copying ? ("backup_running" as const) : null;
  return { all: s.canGoBack ? ("switch_is_new" as const) : null, bigin };
}
export type Held = Awaited<ReturnType<typeof held>>;

/** A Job that may go once it ended before a day, which it takes. A to-do that is still open means that somebody isn't done with it. */
const jobMayGo = (h: Held) =>
  `j.business_id = :business AND j.status = 'Closed' AND ${ENDED} < ? AND NOT EXISTS (SELECT 1 FROM todo t WHERE t.job_id = j.id AND t.done_at IS NULL)
   ${h.bigin ? "AND NOT EXISTS (SELECT 1 FROM job_bigin b WHERE b.job_id = j.id)" : ""}`;

/** What hangs on these Jobs. The plus keeps SQLite from going through all that a business has instead. Takes the ids of the Jobs. */
const ON_THESE = "job_id IN (SELECT value FROM json_each(?)) AND +business_id = :business";
/** The files from Bigin on Jobs and their Visits. Takes the ids of the Jobs. */
const BIGIN_FILES = `
  SELECT f.bigin_id AS id, f.content_type AS type FROM bigin_file f INDEXED BY bigin_file_belongs_to WHERE f.business_id = :business AND f.state != 'deleted' AND f.belongs_to IN (
    SELECT b.bigin_id FROM json_each(?1) i CROSS JOIN job_bigin b ON b.job_id = i.value WHERE b.business_id = :business
    UNION SELECT b.bigin_id FROM json_each(?1) i CROSS JOIN visit v ON v.job_id = i.value CROSS JOIN visit_bigin b ON b.visit_id = v.id WHERE +v.business_id = :business)
  UNION SELECT substr(id, 7), content_type FROM photo WHERE ${ON_THESE.replace("?", "?1")} AND id LIKE 'bigin-%'`;
const PICTURE = "bigin_file f INDEXED BY bigin_file_belongs_to ON f.business_id = :business AND f.belongs_to = b.bigin_id AND f.content_type LIKE 'image/%'";
const isPicture = (type: string | null) => type !== null && /^(image|video)\//.test(type);

async function yearsOf(db: BusinessDb): Promise<Years | null> {
  const { results } = await db.prepare("SELECT key, value FROM app_setting WHERE business_id = :business AND key LIKE 'keep\\_years:%' ESCAPE '\\'").all<{ key: string; value: string }>();
  const saved = Object.fromEntries(results.map((s) => [s.key, Number(s.value)]));
  return NAMES.every((n) => saved[setting(n)]! > 0) ? (Object.fromEntries(NAMES.map((n) => [n, saved[setting(n)]!])) as Years) : null;
}
const openList = (db: BusinessDb) => db.prepare("SELECT * FROM clean_up WHERE business_id = :business AND finished_at IS NULL").first<List>();
const dropOpenList = (db: BusinessDb) => db.prepare("DELETE FROM clean_up WHERE business_id = :business AND approved_at IS NULL");

/** Makes the list of what is old enough, in the place of one that nobody approved. It deletes nothing. */
async function makeList(db: BusinessDb, years: Years, h: Held, now: number, alsoDo: D1PreparedStatement[] = []) {
  const id = crypto.randomUUID();
  const today = capeTownDate(now);
  const [jobs, photos, backup] = [yearsBefore(today, years.jobs), yearsBefore(today, years.photos), yearsBefore(today, years.backup)];
  const add = "INSERT INTO clean_up_item (clean_up_id, kind, record_id)";
  /** Everybody on a Job. Read once, and not again for every contact. */
  const onJobs = (which: string) => `SELECT customer_id FROM job WHERE business_id = :business AND ${which} UNION SELECT payer_id FROM job WHERE business_id = :business AND ${which}`;
  const listed = "(SELECT record_id FROM clean_up_item WHERE clean_up_id = ?1 AND kind = 'job')";
  await db.batch([
    dropOpenList(db),
    db.prepare("INSERT INTO clean_up (id, business_id, made_at, jobs_before, photos_before, backup_before) VALUES (?, :business, ?, ?, ?, ?)").bind(id, now, jobs, photos, backup),
    db.prepare(`${add} SELECT ?, 'job', j.id FROM job j WHERE ${jobMayGo(h)}`).bind(id, jobs),
    // A Job that goes takes its photos along, so it isn't here twice.
    db
      .prepare(
        `${add} SELECT ?, 'photos', j.id FROM job j WHERE ${jobMayGo(h)} AND NOT ${ENDED} < ? AND (EXISTS (SELECT 1 FROM photo WHERE job_id = j.id)
           OR EXISTS (SELECT 1 FROM job_bigin b CROSS JOIN ${PICTURE} WHERE b.job_id = j.id)
           OR EXISTS (SELECT 1 FROM visit v CROSS JOIN visit_bigin b ON b.visit_id = v.id CROSS JOIN ${PICTURE} WHERE v.job_id = j.id))`,
      )
      .bind(id, photos, jobs),
    /*
     * A Contact goes when no Job is left and nobody changed it in the time that Jobs are kept. Of one from Bigin it isn't known when it was
     * last changed there: it goes with its last Job, and without any Job it counts from the day it was copied.
     */
    db
      .prepare(
        `${add} SELECT ?1, 'contact', c.id FROM contact c WHERE c.business_id = :business ${h.bigin ? "AND NOT EXISTS (SELECT 1 FROM contact_bigin b WHERE b.contact_id = c.id)" : ""}
           AND COALESCE((SELECT MAX(at) FROM contact_event WHERE contact_id = c.id), CASE WHEN EXISTS (SELECT 1 FROM contact_bigin b WHERE b.contact_id = c.id)
             AND c.id IN (${onJobs("1")}) THEN 0 ELSE c.updated_at END) < ?2
           AND c.id NOT IN (${onJobs(`id NOT IN ${listed}`)})
           AND NOT EXISTS (SELECT 1 FROM client_message WHERE contact_id = c.id AND business_id = :business AND job_id NOT IN ${listed})
           AND NOT EXISTS (SELECT 1 FROM contact_company WHERE company_id = c.id AND business_id = :business)`,
      )
      .bind(id, startOf(jobs)),
    db
      .prepare(`${add} SELECT ?, 'backup', business_id FROM bigin_backup b WHERE business_id = :business AND ${dayOf("finished_at")} < ? AND EXISTS (SELECT 1 FROM bigin_backup_list WHERE business_id = :business) ${h.bigin ? "AND 0" : ""}`)
      .bind(id, backup),
    ...alsoDo,
  ]);
}

const TODO = "Look at the old records that can be deleted, under Menu, Old records";

/** On the schedule, at night: the list of this month, and a to-do for the owner when there is something on it. */
export async function monthlyList(db: BusinessDb, now: number) {
  const years = await yearsOf(db);
  if (!years) return;
  const month = startOf(`${capeTownDate(now).slice(0, 7)}-01`);
  if (await db.prepare("SELECT 1 FROM clean_up WHERE business_id = :business AND (made_at >= ? OR (approved_at IS NOT NULL AND finished_at IS NULL))").bind(month).first()) return;
  const h = await held(db, now);
  if (h.all) return;
  await makeList(db, years, h, now, [
    db
      .prepare(
        `INSERT INTO todo (id, business_id, what, for_user, made_by, made_at) SELECT lower(hex(randomblob(16))), :business, ?1, u.id, u.id, ?2 FROM app_user u
         WHERE u.business_id = :business AND u.is_owner = 1 AND u.active = 1 AND NOT EXISTS (SELECT 1 FROM todo WHERE for_user = u.id AND business_id = :business AND what = ?1 AND done_at IS NULL)
           AND EXISTS (SELECT 1 FROM clean_up c JOIN clean_up_item i ON i.clean_up_id = c.id WHERE c.business_id = :business AND c.finished_at IS NULL)`,
      )
      .bind(TODO, now),
  ]);
}

const deleteFiles = async (bucket: R2Bucket, keys: string[]) => {
  const all = [...new Set(keys)];
  for (let i = 0; i < all.length; i += FILES_AT_ONCE) await bucket.delete(all.slice(i, i + FILES_AT_ONCE));
};

/** Deletes Jobs with everything on them: first the files, then the records, together with `alsoDo`. Gives how many photos went. */
export async function deleteJobs(db: BusinessDb, bucket: R2Bucket, ids: string[], alsoDo: (photos: number) => D1PreparedStatement[]) {
  const jobs = json(ids);
  const [photos, files] = (await db.batch([
    db.prepare(`SELECT r2_key FROM photo WHERE ${ON_THESE}`).bind(jobs),
    db.prepare(BIGIN_FILES).bind(jobs),
  ])) as [D1Result<{ r2_key: string }>, D1Result<{ id: string }>];
  const fromBigin = files.results.map((f) => f.id);
  // The list that was read from Zoho Books names jobs too. It is made again the next time.
  if (ids.length > 0) await deleteFiles(bucket, [...photos.results.map((p) => p.r2_key), ...fromBigin.map((id) => fileKey(db, id)), listKey(db)]);
  const goes = (table: string) => db.prepare(`DELETE FROM ${table} WHERE ${ON_THESE}`).bind(jobs);
  await db.batch([
    db
      .prepare(
        `INSERT INTO deleted_jobs (business_id, month, jobs, highest, highest_own)
         SELECT :business, substr(${ENDED}, 1, 7) AS month, COUNT(*), COALESCE(MAX(j.number) FILTER (WHERE j.number < ${FIRST_OWN_NUMBER}), 0), COALESCE(MAX(j.number) FILTER (WHERE j.number >= ${FIRST_OWN_NUMBER}), 0)
         FROM job j WHERE j.business_id = :business AND j.id IN (SELECT value FROM json_each(?)) GROUP BY month
         ON CONFLICT (business_id, month) DO UPDATE SET jobs = jobs + excluded.jobs, highest = MAX(highest, excluded.highest), highest_own = MAX(highest_own, excluded.highest_own)`,
      )
      .bind(jobs),
    filesAreGone(db, fromBigin),
    // What the copy noted about them has the name of the client.
    db
      .prepare(
        `DELETE FROM bigin_note WHERE business_id = :business AND ((module = 'Pipelines' AND bigin_id IN (SELECT b.bigin_id FROM json_each(?1) i CROSS JOIN job_bigin b ON b.job_id = i.value))
           OR (module = 'Events' AND bigin_id IN (SELECT b.bigin_id FROM json_each(?1) i CROSS JOIN visit v ON v.job_id = i.value CROSS JOIN visit_bigin b ON b.visit_id = v.id)))`,
      )
      .bind(jobs),
    // The steps of a part go with it, and what links a job or visit to Bigin goes with those.
    ...["todo", "job_assigned", "client_message", "book_number", "part", "photo", "visit_before", "visit"].map(goes),
    db.prepare("DELETE FROM job_event WHERE job_id IN (SELECT id FROM job WHERE business_id = :business AND id IN (SELECT value FROM json_each(?)))").bind(jobs),
    db.prepare("DELETE FROM job WHERE business_id = :business AND id IN (SELECT value FROM json_each(?))").bind(jobs),
    ...alsoDo(photos.results.length),
  ]);
  return photos.results.length;
}

/** Deletes Contacts that no Job and no message needs any more, with the files that they had in Bigin. */
export async function deleteContacts(db: BusinessDb, bucket: R2Bucket, ids: string[], alsoDo: D1PreparedStatement[]) {
  const contacts = json(ids);
  const inBigin = "SELECT b.bigin_id FROM json_each(?) i CROSS JOIN contact_bigin b ON b.contact_id = i.value WHERE +b.business_id = :business";
  const { results } = await db
    .prepare(`SELECT bigin_id AS id FROM bigin_file INDEXED BY bigin_file_belongs_to WHERE business_id = :business AND state != 'deleted' AND belongs_to IN (${inBigin})`)
    .bind(contacts)
    .all<{ id: string }>();
  await deleteFiles(bucket, results.map((f) => fileKey(db, f.id)));
  await db.batch([
    filesAreGone(db, results.map((f) => f.id)),
    db.prepare(`DELETE FROM bigin_note WHERE business_id = :business AND module IN ('Contacts', 'Accounts') AND bigin_id IN (${inBigin})`).bind(contacts),
    db.prepare("DELETE FROM contact WHERE business_id = :business AND id IN (SELECT value FROM json_each(?))").bind(contacts),
    ...alsoDo,
  ]);
}

/** The next part of the backup of Bigin. A file on a job that is still here stays with that job. Says whether that was all of it. */
async function deleteSomeOfBackup(db: BusinessDb, bucket: R2Bucket): Promise<boolean> {
  for (const prefix of backupLists(db)) {
    const { objects } = await bucket.list({ prefix });
    if (objects.length === 0) continue;
    await bucket.delete(objects.map((o) => o.key));
    return false;
  }
  const { results } = await db
    .prepare(
      `SELECT f.bigin_id AS id FROM bigin_file f WHERE f.business_id = :business AND f.state != 'deleted'
         AND NOT EXISTS (SELECT 1 FROM job_bigin b WHERE b.business_id = :business AND b.bigin_id = f.belongs_to)
         AND NOT EXISTS (SELECT 1 FROM visit_bigin b WHERE b.business_id = :business AND b.bigin_id = f.belongs_to)
         AND NOT EXISTS (SELECT 1 FROM photo p WHERE p.id = 'bigin-' || f.bigin_id) LIMIT ?`,
    )
    .bind(FILES_AT_ONCE)
    .all<{ id: string }>();
  if (results.length === 0) return true;
  await deleteFiles(bucket, results.map((f) => fileKey(db, f.id)));
  await filesAreGone(db, results.map((f) => f.id)).run();
  return false;
}

/** Does the next few of an approved list, if there is one and nobody else is at it. Says whether there is more to do. */
export async function cleanUpStep(db: BusinessDb, bucket: R2Bucket, clock: Clock): Promise<boolean> {
  const now = clock.now();
  const l = await db
    .prepare("UPDATE clean_up SET busy_until = ? WHERE business_id = :business AND approved_at IS NOT NULL AND finished_at IS NULL AND (busy_until IS NULL OR busy_until <= ?) RETURNING *")
    .bind(now + BUSY_MS, now)
    .first<List>();
  if (!l) return false;
  try {
    const h = await held(db, now);
    const { results } = await db
      .prepare(`SELECT kind, record_id AS id FROM clean_up_item WHERE clean_up_id = ? ORDER BY CASE kind ${KINDS.map((k, i) => `WHEN '${k}' THEN ${i}`).join(" ")} END, record_id LIMIT ?`)
      .bind(l.id, AT_ONCE)
      .all<{ kind: Kind; id: string }>();
    const kind = results[0]?.kind;
    if (!kind) {
      await db.batch([countAll(db), db.prepare("UPDATE clean_up SET finished_at = ?, busy_until = NULL, last_error_at = NULL WHERE id = ? AND business_id = :business").bind(now, l.id)]);
      return false;
    }
    const ids = json(results.filter((i) => i.kind === kind).map((i) => i.id));
    /** Takes these off the list, and counts what went. */
    const done = (counts: Partial<Record<"jobs" | "photos" | "contacts" | "backup", number>>) => [
      db.prepare("DELETE FROM clean_up_item WHERE clean_up_id = ? AND kind = ? AND record_id IN (SELECT value FROM json_each(?))").bind(l.id, kind, ids),
      db
        .prepare("UPDATE clean_up SET jobs = jobs + ?, photos = photos + ?, contacts = contacts + ?, backup = backup + ?, busy_until = NULL, last_error_at = NULL WHERE id = ? AND business_id = :business")
        .bind(counts.jobs ?? 0, counts.photos ?? 0, counts.contacts ?? 0, counts.backup ?? 0, l.id),
    ];

    if (kind === "backup") {
      if (h.bigin || (await deleteSomeOfBackup(db, bucket))) {
        await db.batch([
          ...(h.bigin ? [] : ["bigin_backup_list", "bigin_note", "bigin_seen"].map((table) => db.prepare(`DELETE FROM ${table} WHERE business_id = :business`))),
          ...done({ backup: h.bigin ? 0 : 1 }),
        ]);
      } else await db.prepare("UPDATE clean_up SET busy_until = NULL WHERE id = ? AND business_id = :business").bind(l.id).run();
      return true;
    }
    if (kind === "contact") {
      const { results: going } = await db
        .prepare(
          `SELECT c.id FROM contact c WHERE c.business_id = :business AND c.id IN (SELECT value FROM json_each(?1)) AND c.updated_at <= ?2 AND NOT EXISTS (SELECT 1 FROM contact_event WHERE contact_id = c.id AND at > ?2)
             ${h.bigin ? "AND NOT EXISTS (SELECT 1 FROM contact_bigin b WHERE b.contact_id = c.id)" : ""}
             AND NOT EXISTS (SELECT 1 FROM job WHERE business_id = :business AND customer_id = c.id) AND NOT EXISTS (SELECT 1 FROM job WHERE business_id = :business AND payer_id = c.id) AND NOT EXISTS (SELECT 1 FROM client_message WHERE contact_id = c.id AND business_id = :business)
             AND NOT EXISTS (SELECT 1 FROM contact_company WHERE company_id = c.id AND business_id = :business)`,
        )
        .bind(ids, l.made_at)
        .all<{ id: string }>();
      await deleteContacts(db, bucket, going.map((c) => c.id), done({ contacts: going.length }));
      return true;
    }
    const { results: going } = await db
      .prepare(`SELECT j.id FROM job j WHERE ${jobMayGo(h)} AND j.id IN (SELECT value FROM json_each(?))`)
      .bind(kind === "job" ? l.jobs_before : l.photos_before, ids)
      .all<{ id: string }>();
    const jobIds = going.map((j) => j.id);
    if (kind === "job") {
      await deleteJobs(db, bucket, jobIds, (photos) => done({ jobs: jobIds.length, photos }));
      return true;
    }
    await deletePhotos(db, bucket, jobIds, l, now, done);
    return true;
  } catch (e) {
    logProblem("Deleting old records stopped", e);
    await db.prepare("UPDATE clean_up SET busy_until = NULL, last_error_at = ? WHERE id = ? AND business_id = :business").bind(now, l.id).run();
    return false;
  }
}

/** Deletes the photos of Jobs that stay. A photo that was added after the list was made isn't on it. */
async function deletePhotos(db: BusinessDb, bucket: R2Bucket, ids: string[], l: List, now: number, done: (counts: { photos: number }) => D1PreparedStatement[]) {
  const jobs = json(ids);
  const theirs = `${ON_THESE} AND added_at <= ?`;
  const [photos, files] = (await db.batch([
    db.prepare(`SELECT r2_key FROM photo WHERE ${theirs}`).bind(jobs, l.made_at),
    db.prepare(BIGIN_FILES).bind(jobs),
  ])) as [D1Result<{ r2_key: string }>, D1Result<{ id: string; type: string | null }>];
  const pictures = files.results.filter((f) => isPicture(f.type)).map((f) => f.id);
  await deleteFiles(bucket, [...photos.results.map((p) => p.r2_key), ...pictures.map((id) => fileKey(db, id))]);
  await db.batch([
    db
      .prepare(
        `INSERT INTO job_event (id, job_id, at, by_user, from_status, to_status, note, kind)
         SELECT lower(hex(randomblob(16))), j.id, ?, ?, j.status, j.status, 'Photos deleted, because they were older than we keep them', 'photo' FROM job j WHERE j.business_id = :business AND j.id IN (SELECT value FROM json_each(?))`,
      )
      .bind(now, l.approved_by, jobs),
    db.prepare(`DELETE FROM photo WHERE ${theirs}`).bind(jobs, l.made_at),
    filesAreGone(db, pictures),
    ...done({ photos: photos.results.length }),
  ]);
}

/** The records on the open list of one kind, the oldest first. */
const SHOWN: Record<Exclude<Kind, "backup">, string> = {
  job: `SELECT j.id, 'AR' || j.number AS job, cu.name, j.appliance_type AS what, ${ENDED} AS day, j.closed_on IS NULL AS about, (SELECT COUNT(*) FROM photo WHERE job_id = j.id) AS photos
        FROM clean_up_item i JOIN job j ON j.id = i.record_id AND j.business_id = :business JOIN contact cu ON cu.id = j.customer_id`,
  photos: "",
  contact: `SELECT c.id, NULL AS job, c.name, iif(c.kind = 'person', 'Contact', 'Company') AS what, NULL AS day, 0 AS about, 0 AS photos FROM clean_up_item i JOIN contact c ON c.id = i.record_id AND c.business_id = :business`,
};
SHOWN.photos = SHOWN.job;

/** Owner-only, at /old-records. */
export function oldRecordRoutes() {
  const r = new Hono<AppContext>();
  r.use(requireOwner);

  const view = async (db: BusinessDb, now: number) => {
    // While it is deleting, the screen asks for this after every step and shows no photos.
    const [years, h, l] = await Promise.all([yearsOf(db), held(db, now), openList(db)]);
    const [counts, photos, before, months, linked] = (await db.batch([
      db.prepare("SELECT kind, COUNT(*) AS n FROM clean_up_item WHERE clean_up_id = ? GROUP BY kind").bind(l?.id ?? ""),
      db.prepare("SELECT COUNT(*) AS n FROM clean_up_item i JOIN photo p ON p.job_id = i.record_id WHERE i.clean_up_id = ? AND i.kind IN ('photos', 'job') AND p.business_id = :business").bind(l && !l.approved_at ? l.id : ""),
      db.prepare("SELECT c.finished_at AS at, u.name AS by_name, c.jobs, c.photos, c.contacts, c.backup FROM clean_up c JOIN app_user u ON u.id = c.approved_by WHERE c.business_id = :business AND c.finished_at IS NOT NULL ORDER BY c.finished_at DESC LIMIT 24"),
      db.prepare("SELECT month, jobs FROM deleted_jobs WHERE business_id = :business ORDER BY month DESC"),
      db.prepare("SELECT EXISTS (SELECT 1 FROM job_bigin WHERE business_id = :business) OR EXISTS (SELECT 1 FROM contact_bigin WHERE business_id = :business) AS yes"),
    ])) as [
      D1Result<{ kind: Kind; n: number }>, D1Result<{ n: number }>, D1Result<{ at: number; by_name: string; jobs: number; photos: number; contacts: number; backup: number }>,
      D1Result<{ month: string; jobs: number }>, D1Result<{ yes: number }>,
    ];
    const n = Object.fromEntries(counts.results.map((c) => [c.kind, c.n])) as Partial<Record<Kind, number>>;
    return {
      years, suggested: SUGGESTED,
      /** Why something, or everything, has to wait. */
      waitsFor: h.all ?? (linked.results[0]!.yes === 1 ? h.bigin : null),
      list: l && {
        id: l.id, madeAt: l.made_at, approvedAt: l.approved_at, stuck: l.last_error_at !== null,
        jobsBefore: l.jobs_before, photosBefore: l.photos_before,
        total: Object.values(n).reduce((a, b) => a + b, 0), jobs: n.job ?? 0, photoJobs: n.photos ?? 0, photos: photos.results[0]!.n, contacts: n.contact ?? 0, backup: (n.backup ?? 0) > 0,
      },
      before: before.results.map((b) => ({ at: b.at, by: b.by_name, jobs: b.jobs, photos: b.photos, contacts: b.contacts, backup: b.backup > 0 })),
      months: months.results,
    };
  };

  r.get("/", async (c) => c.json(await view(c.var.db, c.var.deps.clock.now())));

  /** One page of what is on the list: `kind` and `page`. */
  r.get("/list", async (c) => {
    const kind = c.req.query("kind") as Exclude<Kind, "backup">;
    if (!(kind in SHOWN)) return c.json({ error: "unknown_kind" }, 400);
    const page = Math.min(Math.max(1, Math.trunc(Number(c.req.query("page"))) || 1), 10_000);
    const { results } = await c.var.db
      .prepare(`SELECT * FROM (${SHOWN[kind]} WHERE i.clean_up_id = (SELECT id FROM clean_up WHERE business_id = :business AND finished_at IS NULL) AND i.kind = ?) ORDER BY day, job, name, id LIMIT ? OFFSET ?`)
      .bind(kind, PAGE + 1, (page - 1) * PAGE)
      .all<{ id: string; job: string | null; name: string; what: string; day: string | null; about: number; photos: number }>();
    return c.json({ page, more: results.length > PAGE, records: results.slice(0, PAGE).map((x) => ({ ...x, about: x.about === 1 })) });
  });

  /** How long to keep things. A list that was made with other years goes. */
  r.put("/years", async (c) => {
    const { db } = c.var;
    const b = ((await c.req.json().catch(() => null)) ?? {}) as Partial<Record<keyof Years, unknown>>;
    if (!NAMES.every((n) => Number.isInteger(b[n]) && (b[n] as number) >= 1 && (b[n] as number) <= MOST_YEARS)) return c.json({ error: "invalid_years" }, 400);
    if ((b.photos as number) > (b.jobs as number)) return c.json({ error: "photos_longer_than_jobs" }, 400);
    if ((await openList(db))?.approved_at) return c.json({ error: "still_deleting" }, 409);
    await db.batch([
      dropOpenList(db),
      ...NAMES.map((n) =>
        db.prepare("INSERT INTO app_setting (business_id, key, value) VALUES (:business, ?, ?) ON CONFLICT (business_id, key) DO UPDATE SET value = excluded.value").bind(setting(n), String(b[n])),
      ),
    ]);
    return c.json(await view(db, c.var.deps.clock.now()));
  });

  r.post("/:action{list|leave-out|approve|step}", async (c) => {
    const { db, deps, user } = c.var;
    const now = deps.clock.now();
    const action = c.req.param("action");
    const b = ((await c.req.json().catch(() => null)) ?? {}) as { id?: unknown; total?: unknown; kind?: unknown; record?: unknown };
    const refuse = (error: string) => c.json({ error }, 409);
    const l = await openList(db);
    let more = false;

    if (action === "step") {
      more = await cleanUpStep(db, c.env.PHOTOS, deps.clock);
    } else {
      if (l?.approved_at) return refuse("still_deleting");
      const h = await held(db, now);
      if (h.all) return refuse(h.all);
      if (action === "list") {
        const years = await yearsOf(db);
        if (!years) return refuse("years_first");
        await makeList(db, years, h, now);
      } else {
        if (!l || b.id !== l.id) return refuse("changed_meanwhile");
        if (action === "leave-out") {
          await db.batch([
            db.prepare("DELETE FROM clean_up_item WHERE clean_up_id = ? AND kind = ? AND record_id = ?").bind(l.id, String(b.kind), String(b.record)),
            // Whoever is on a Job that stays, stays too.
            db
              .prepare(
                `DELETE FROM clean_up_item WHERE clean_up_id = ?1 AND kind = 'contact' AND ?2 = 'job' AND record_id IN (SELECT customer_id FROM job WHERE id = ?3 AND business_id = :business UNION SELECT payer_id FROM job WHERE id = ?3 AND business_id = :business)`,
              )
              .bind(l.id, String(b.kind), String(b.record)),
          ]);
        } else {
          // The number of records goes along, so that a yes is to the list as the owner saw it.
          const yes = await db
            .prepare("UPDATE clean_up SET approved_at = ?, approved_by = ? WHERE id = ? AND business_id = :business AND approved_at IS NULL AND ? = (SELECT COUNT(*) FROM clean_up_item WHERE clean_up_id = clean_up.id) AND EXISTS (SELECT 1 FROM clean_up_item WHERE clean_up_id = clean_up.id)")
            .bind(now, user.id, l.id, Number(b.total))
            .run();
          if (yes.meta.changes === 0) return refuse("changed_meanwhile");
          more = true;
        }
      }
    }
    return c.json({ ...(await view(db, now)), more });
  });

  return r;
}
