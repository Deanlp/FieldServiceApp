import { Hono } from "hono";
import { CSV_START, csvLine } from "../domain/csv";
import { fileKind, KIND_BYTES, opensAsNamed, SHOWN_AS_PHOTO } from "../domain/file-kind";
import { storageCost } from "../domain/storage-cost";
import { ARCHIVE_MODULES, OutsideSystemError, type ArchiveModule, type BiginArchive } from "./adapters";
import type { AppContext, Clock } from "./app";
import { requireOwner } from "./auth";
import { copier, inGroups, json, makeCopier } from "./bigin-jobs";
import type { BusinessDb } from "./business";
import { logProblem } from "./log";

/**
 * Brings the photos and files in Bigin across, and saves one full backup of it (#57, ADR 0029). Bigin is only read.
 *
 * `bigin_backup` says where it is. First it lists every file, which copies none, so that the owner sees how much there is and what keeping it
 * costs. When the owner says so, it goes through the rest of STEPS, a little at a time. What a step did and the place to go on from are saved
 * together, and a file is saved under its own id, so stopping halfway and starting again makes nothing twice.
 */
const STEPS = ["Count", "Ask", ...ARCHIVE_MODULES, "Notes", "Files", "List"] as const;
type Step = (typeof STEPS)[number];

/** What one go takes at most: calls to Bigin and queries. The smallest Cloudflare plan allows 50 of each in a run. */
const CALLS_PER_RUN = 44;
const QUERIES_PER_RUN = 44;
const COST: { calls: number; queries: number } = { calls: 20, queries: 7 };
/** Files that are copied at the same time, and in one go. */
const FILES_AT_ONCE = 4;
const FILES_PER_GO = 20;
/** A file that Bigin doesn't hand over in this many tries is listed, so that the rest can go on. */
const MAX_TRIES = 5;
const LIST_PAGE = 2000;
/** Longer than twenty large files take. After it, somebody else may do the step. */
const BUSY_MS = 7 * 60_000;
const SHOWN = 100;

interface Backup {
  step: Step;
  place: string | null;
  part: number;
  measured_at: number | null;
  started_at: number | null;
  finished_at: number | null;
  stopped: number;
  last_error: string | null;
  last_error_at: number | null;
  files: number;
  bytes: number;
  saved: number;
  failed: number;
  photos: number;
  other_bytes: number;
}
interface FileRow {
  bigin_id: string;
  module: ArchiveModule | null;
  record_id: string;
  name: string;
  size_bytes: number;
  tries: number;
}

const folder = (db: BusinessDb) => `bigin/${db.businessId}`;
export const fileKey = (db: BusinessDb, id: string) => `${folder(db)}/files/${id}`;
/** Where the lists are, and the pages of one that isn't finished. */
export const backupLists = (db: BusinessDb) => [`${folder(db)}/lists/`, `${folder(db)}/pages/`];
/** Notes that files are deleted from the storage. Only the id stays, so that they are never copied or hung on a job again. */
export const filesAreGone = (db: BusinessDb, ids: string[]) =>
  db.prepare("UPDATE bigin_file SET state = 'deleted', name = '', problem = NULL, content_type = NULL, size_bytes = 0 WHERE business_id = :business AND bigin_id IN (SELECT value FROM json_each(?))").bind(json(ids));
const listName = (module: (typeof ARCHIVE_MODULES)[number]) => `${module}.zip`;
/** Everything that the owner can download from the screen. */
const LISTS = [...ARCHIVE_MODULES.map(listName), "Notes.csv", "Files.csv"];
const NOTE_COLUMNS = ["Note id", "On", "Record id", "Title", "Note", "Created", "Changed", "By"];
const FILE_COLUMNS = ["File id", "Name", "On", "Record id", "Added", "Bytes", "Saved", "Problem", "Where it is in the storage"];

const backupOf = (db: BusinessDb) => db.prepare("SELECT * FROM bigin_backup WHERE business_id = :business").first<Backup>();

/** Puts a file in the storage while it comes in. Gives how many bytes arrived. */
async function store(bucket: R2Bucket, key: string, file: { body: ReadableStream; size: number | null }, contentType?: string): Promise<number> {
  const options = { httpMetadata: { contentType: contentType ?? "application/octet-stream" } };
  // The storage has to know the length before it starts, so a file that comes without one is read whole first.
  const body = file.size === null ? await new Response(file.body).arrayBuffer() : file.body.pipeThrough(new FixedLengthStream(file.size));
  return (await bucket.put(key, body, options)).size;
}

/** The pages of a list, one after the other, as one file. */
async function joinPages(db: BusinessDb, bucket: R2Bucket, name: string): Promise<number> {
  const prefix = `${folder(db)}/pages/${name}/`;
  const pages: R2Object[] = [];
  for (let cursor: string | undefined; ; ) {
    const found: R2Objects = await bucket.list({ prefix, cursor });
    pages.push(...found.objects);
    if (!found.truncated) break;
    cursor = found.cursor;
  }
  const size = pages.reduce((n, p) => n + p.size, 0);
  const { readable, writable } = new FixedLengthStream(size);
  const saved = bucket.put(`${folder(db)}/lists/${name}`, readable, { httpMetadata: { contentType: "text/csv; charset=utf-8" } });
  const fill = (async () => {
    for (const p of pages) await (await bucket.get(p.key))!.body.pipeTo(writable, { preventClose: true });
    await writable.close();
  })();
  await Promise.all([saved, fill]);
  await bucket.delete(pages.map((p) => p.key));
  return size;
}
const savePage = (db: BusinessDb, bucket: R2Bucket, name: string, part: number, columns: string[], rows: (string | number | null)[][]) =>
  bucket.put(`${folder(db)}/pages/${name}/${String(part).padStart(6, "0")}.csv`, (part === 0 ? CSV_START + csvLine(columns) : "") + rows.map(csvLine).join(""));
/** Pages of a pass that was started over. */
async function clearPages(db: BusinessDb, bucket: R2Bucket) {
  for (;;) {
    const { objects } = await bucket.list({ prefix: `${folder(db)}/pages/` });
    if (objects.length === 0) return;
    await bucket.delete(objects.map((o) => o.key));
  }
}

const noteList = (db: BusinessDb, name: string, inBigin: number | null, saved: number, size: number, now: number) =>
  db
    .prepare(
      `INSERT INTO bigin_backup_list (business_id, name, in_bigin, saved, size_bytes, saved_at) VALUES (:business, ?, ?, ?, ?, ?)
       ON CONFLICT (business_id, name) DO UPDATE SET in_bigin = excluded.in_bigin, saved = excluded.saved, size_bytes = excluded.size_bytes, saved_at = excluded.saved_at`,
    )
    .bind(name, inBigin, saved, size, now);

/**
 * Hangs saved pictures on their job, and on the visit they were added to. Without ids it looks at all of them, for jobs that came later.
 * They have no kind yet: somebody says what is on one when they next open the job (ADR 0020).
 */
const hangOnJobs = (db: BusinessDb, now: number, ids?: string[]) => [
  makeCopier(db, now),
  db
    .prepare(
      `INSERT OR IGNORE INTO photo (id, business_id, job_id, visit_id, kind, kind_at, r2_key, content_type, size_bytes, added_by, added_at)
       SELECT 'bigin-' || f.bigin_id, :business, COALESCE(v.job_id, j.job_id), v.id, NULL, f.made_at, ? || f.bigin_id, f.content_type, f.size_bytes, ?, f.made_at
       FROM bigin_file f LEFT JOIN job_bigin j ON j.business_id = :business AND j.bigin_id = f.belongs_to
         LEFT JOIN visit_bigin b ON b.business_id = :business AND b.bigin_id = f.belongs_to LEFT JOIN visit v ON v.id = b.visit_id
       WHERE f.business_id = :business AND f.state = 'saved' AND f.content_type IN (SELECT value FROM json_each(?)) AND COALESCE(v.job_id, j.job_id) IS NOT NULL
         ${ids ? "AND f.bigin_id IN (SELECT value FROM json_each(?))" : ""}`,
    )
    .bind(fileKey(db, ""), copier(db), json([...SHOWN_AS_PHOTO]), ...(ids ? [json(ids)] : [])),
];

/** Counts everything again. It reads every file, so it is only done when a step ends. */
export const countAll = (db: BusinessDb) =>
  db.prepare(
    `UPDATE bigin_backup SET
       (files, bytes, saved, failed) = (SELECT COUNT(*), COALESCE(SUM(size_bytes), 0), COUNT(*) FILTER (WHERE state = 'saved'), COUNT(*) FILTER (WHERE state = 'failed') FROM bigin_file WHERE business_id = :business AND state != 'deleted'),
       (photos, other_bytes) = (SELECT COUNT(*) FILTER (WHERE id LIKE 'bigin-%'), COALESCE(SUM(size_bytes) FILTER (WHERE id NOT LIKE 'bigin-%'), 0) FROM photo WHERE business_id = :business)
     WHERE business_id = :business`,
  );

/** What became of one file. */
type Outcome = { id: string; state: "saved" | "failed" | "waiting"; problem: string | null; type: string | null };

async function copyFile(db: BusinessDb, archive: BiginArchive, bucket: R2Bucket, f: FileRow): Promise<{ outcome: Outcome; error?: unknown }> {
  const end = (state: Outcome["state"], problem: string | null, type: string | null = null) => ({ outcome: { id: f.bigin_id, state, problem, type } });
  if (!f.module) return end("failed", "Bigin doesn't say what it is on");
  try {
    const file = await archive.file({ module: f.module, recordId: f.record_id, id: f.bigin_id });
    if ("gone" in file) return end("failed", file.gone.slice(0, 200));
    const key = fileKey(db, f.bigin_id);
    const arrived = await store(bucket, key, file);
    // Looked at where it is saved, and not on its way there. What is wrong is kept all the same, because it is all there is.
    const head = arrived === 0 ? new Uint8Array() : new Uint8Array(await (await bucket.get(key, { range: { offset: 0, length: Math.min(KIND_BYTES, arrived) } }))!.arrayBuffer());
    const kind = fileKind(head);
    if (arrived !== f.size_bytes) return end("failed", `Bigin says ${f.size_bytes} bytes, and ${arrived} arrived`, kind);
    if (!opensAsNamed(f.name, kind)) return end("failed", "It doesn't open as what its name says", kind);
    return end("saved", null, kind ?? "application/octet-stream");
  } catch (error) {
    // Bigin or the storage was away. The same file again next time, and after a few times it is listed.
    const known = error instanceof OutsideSystemError;
    if (known && !error.retryable) return { ...end("waiting", null), error };
    if (!known) logProblem("A file from Bigin wasn't saved", error);
    return f.tries + 1 >= MAX_TRIES ? end("failed", known ? error.message.slice(0, 200) : "It couldn't be saved") : { ...end("waiting", null), error };
  }
}

/** The next few files, the newest first. `place` is the last one that is done. */
async function copyFiles(db: BusinessDb, archive: BiginArchive, bucket: R2Bucket, now: number, place: string | null): Promise<{ place: string | null; more: boolean; error?: unknown }> {
  const { results } = await db
    .prepare("SELECT bigin_id, module, record_id, name, size_bytes, tries FROM bigin_file WHERE business_id = :business AND state = 'waiting' AND bigin_id < ? ORDER BY bigin_id DESC LIMIT ?")
    .bind(place ?? "~", FILES_PER_GO)
    .all<FileRow>();
  const done: Awaited<ReturnType<typeof copyFile>>[] = [];
  let failed: (typeof done)[number] | undefined;
  for (let i = 0; i < results.length && !failed; i += FILES_AT_ONCE) {
    done.push(...(await Promise.all(results.slice(i, i + FILES_AT_ONCE).map((f) => copyFile(db, archive, bucket, f)))));
    failed = done.find((d) => "error" in d);
    if (!failed) place = results[Math.min(i + FILES_AT_ONCE, results.length) - 1]!.bigin_id;
  }
  if (done.length > 0) {
    const saved = done.filter((d) => d.outcome.state === "saved" && SHOWN_AS_PHOTO.includes(d.outcome.type!)).map((d) => d.outcome.id);
    await db.batch([
      db
        .prepare(
          `UPDATE bigin_file SET tries = tries + 1,
             (state, problem, content_type) = (SELECT value->>'state', value->>'problem', value->>'type' FROM json_each(?1) WHERE value->>'id' = bigin_id)
           WHERE business_id = :business AND bigin_id IN (SELECT value->>'id' FROM json_each(?1))`,
        )
        .bind(json(done.map((d) => d.outcome))),
      db
        .prepare("UPDATE bigin_backup SET saved = saved + ?, failed = failed + ? WHERE business_id = :business")
        .bind(done.filter((d) => d.outcome.state === "saved").length, done.filter((d) => d.outcome.state === "failed").length),
      ...(saved.length > 0 ? hangOnJobs(db, now, saved) : []),
    ]);
  }
  return { place, more: results.length === FILES_PER_GO, ...(failed && { error: failed.error }) };
}

/** Whether there is more to do now. `waiting` when Bigin is still busy, so there is no use in asking again at once. */
type Went = { more: boolean; waiting?: boolean };

/** Does the next bit, if there is one and nobody else is at it. */
export async function backupStep(db: BusinessDb, archive: BiginArchive, bucket: R2Bucket, clock: Clock): Promise<Went> {
  const now = clock.now();
  const b = await db
    .prepare(
      `UPDATE bigin_backup SET busy_until = ? WHERE business_id = :business AND finished_at IS NULL AND stopped = 0 AND step != 'Ask' AND (busy_until IS NULL OR busy_until <= ?) RETURNING *`,
    )
    .bind(now + BUSY_MS, now)
    .first<Backup>();
  if (!b) return { more: false };
  /** Saves the place to go on from, together with what was done. */
  const goOn = async (writes: D1PreparedStatement[], to: { step?: Step; place?: string | null; part?: number }) => {
    const step = to.step ?? b.step;
    await db.batch([
      ...writes,
      db
        .prepare(
          `UPDATE bigin_backup SET step = ?, place = ?, part = ?, busy_until = NULL, last_error = NULL, last_error_at = NULL, measured_at = CASE WHEN ? = 'Ask' THEN ? ELSE measured_at END WHERE business_id = :business`,
        )
        .bind(step, to.place ?? null, to.part ?? 0, step, now),
    ]);
    return { more: step !== "Ask" };
  };
  const next = STEPS[STEPS.indexOf(b.step) + 1]!;
  try {
    if (b.step === "Count") {
      const files = await archive.files(b.place);
      if (files.length === 0) return await goOn([countAll(db)], { step: "Ask" });
      return await goOn([
        db.prepare("UPDATE bigin_backup SET files = files + ?, bytes = bytes + ? WHERE business_id = :business").bind(files.length, files.reduce((n, f) => n + f.size, 0)),
        ...[...inGroups(files)].map((group) =>
          db
            .prepare(
              `INSERT INTO bigin_file (business_id, bigin_id, module, record_id, belongs_to, name, size_bytes, made_at)
               SELECT :business, value->>'id', value->>'module', value->>'recordId', value->>'recordId', value->>'name', value->>'size', value->>'madeAt' FROM json_each(?) WHERE true
               ON CONFLICT (business_id, bigin_id) DO UPDATE SET module = excluded.module, record_id = excluded.record_id, belongs_to = excluded.belongs_to, size_bytes = CASE state WHEN 'saved' THEN size_bytes ELSE excluded.size_bytes END
                 WHERE state != 'deleted' AND (module IS NOT excluded.module OR record_id != excluded.record_id OR (state != 'saved' AND size_bytes != excluded.size_bytes))`,
            )
            .bind(group),
        ),
      ], { place: files.at(-1)!.id, part: b.part + 1 });
    }
    if (b.step === "Notes") {
      // The number of notes so far goes along in the place, behind the id to go on from.
      const [after = null, before = "0"] = b.place?.split(" ") ?? [];
      const notes = await archive.notes(after);
      if (notes.length > 0 || b.part === 0)
        await savePage(db, bucket, "Notes.csv", b.part, NOTE_COLUMNS, notes.map((n) => [n.id, n.module, n.recordId, n.title, n.content, n.madeAt, n.changedAt, n.by]));
      const count = Number(before) + notes.length;
      // A photo can be on a note, and then belongs to what the note is on.
      const whatOn = db
        .prepare(
          `UPDATE bigin_file SET belongs_to = (SELECT value->>'on' FROM json_each(?1) WHERE value->>'id' = record_id)
           WHERE business_id = :business AND module = 'Notes' AND record_id IN (SELECT value->>'id' FROM json_each(?1))`,
        )
        .bind(json(notes.map((n) => ({ id: n.id, on: n.recordId }))));
      if (notes.length > 0) return await goOn([whatOn], { place: `${notes.at(-1)!.id} ${count}`, part: b.part + 1 });
      return await goOn([noteList(db, "Notes.csv", null, count, await joinPages(db, bucket, "Notes.csv"), now)], { step: next });
    }
    if (b.step === "Files") {
      const { place, more, error } = await copyFiles(db, archive, bucket, now, b.place);
      if (error) throw error;
      return await goOn([], more ? { place } : { step: next });
    }
    if (b.step === "List") {
      const { results } = await db
        .prepare("SELECT bigin_id, name, module, record_id, made_at, size_bytes, state, problem, content_type FROM bigin_file WHERE business_id = :business AND state != 'deleted' AND bigin_id > ? ORDER BY bigin_id LIMIT ?")
        .bind(b.place ?? "", LIST_PAGE)
        .all<{ bigin_id: string; name: string; module: string | null; record_id: string; made_at: number; size_bytes: number; state: string; problem: string | null; content_type: string | null }>();
      await savePage(
        db, bucket, "Files.csv", b.part, FILE_COLUMNS,
        results.map((f) => [f.bigin_id, f.name, f.module, f.record_id, f.made_at ? new Date(f.made_at).toISOString() : "", f.size_bytes, f.state === "saved" ? "yes" : "no", f.problem, f.state === "saved" || f.content_type ? fileKey(db, f.bigin_id) : null]),
      );
      if (results.length === LIST_PAGE) return await goOn([], { place: results.at(-1)!.bigin_id, part: b.part + 1 });
      const size = await joinPages(db, bucket, "Files.csv");
      const n = (await db.prepare("SELECT COUNT(*) AS listed, COUNT(*) FILTER (WHERE state = 'saved') AS saved FROM bigin_file WHERE business_id = :business AND state != 'deleted'").first<{ listed: number; saved: number }>())!;
      await db.batch([
        ...hangOnJobs(db, now),
        countAll(db),
        noteList(db, "Files.csv", n.listed, n.saved, size, now),
        db.prepare("UPDATE bigin_backup SET finished_at = ?, busy_until = NULL, place = NULL, last_error = NULL, last_error_at = NULL WHERE business_id = :business").bind(now),
      ]);
      return { more: false };
    }
    const module = b.step as (typeof ARCHIVE_MODULES)[number];
    if (b.place === null) return { ...(await goOn([], { place: await archive.startExport(module) })), waiting: true };
    const ready = await archive.exported(b.place);
    if (!ready) return { ...(await goOn([], { place: b.place })), waiting: true };
    const size = await store(bucket, `${folder(db)}/lists/${listName(module)}`, await archive.exportFile(b.place), "application/zip");
    return await goOn([noteList(db, listName(module), await archive.count(module), ready.count, size, now)], { step: next });
  } catch (e) {
    const known = e instanceof OutsideSystemError;
    if (!known) logProblem("The backup of Bigin stopped", e);
    // An export that went wrong, or that Bigin has thrown away after a day, is made again.
    const startOver = known && !e.retryable && (ARCHIVE_MODULES as readonly string[]).includes(b.step);
    await db
      .prepare(`UPDATE bigin_backup SET busy_until = NULL, last_error = ?, last_error_at = ?${startOver ? ", place = NULL" : ""} WHERE business_id = :business`)
      .bind(known ? e.message.slice(0, 300) : "Something went wrong in the app", now)
      .run();
    return { more: false };
  }
}

/** On the schedule: goes on with it, as far as one run may. */
export async function continueBackup(db: BusinessDb, archive: BiginArchive, bucket: R2Bucket, clock: Clock) {
  if (!archive.ready) return;
  for (let calls = COST.calls, queries = COST.queries; calls <= CALLS_PER_RUN && queries <= QUERIES_PER_RUN; calls += COST.calls, queries += COST.queries) {
    const { more, waiting } = await backupStep(db, archive, bucket, clock);
    if (!more || waiting) return;
  }
}

/** Whether the schedule has to go on with it. */
export const backupIsOpen = async (db: BusinessDb) =>
  (await db.prepare("SELECT 1 FROM bigin_backup WHERE business_id = :business AND finished_at IS NULL AND stopped = 0 AND step != 'Ask'").first()) !== null;

/** Owner-only: see how much there is in Bigin, save it, and download the lists. */
export function biginBackupRoutes() {
  const r = new Hono<AppContext>();
  r.use(requireOwner);

  const view = async (db: BusinessDb, archive: BiginArchive) => {
    const [backup, lists, failed, jobs] = (await db.batch([
      db.prepare("SELECT * FROM bigin_backup WHERE business_id = :business"),
      db.prepare("SELECT name, in_bigin, saved, size_bytes FROM bigin_backup_list WHERE business_id = :business"),
      db.prepare("SELECT name, module, problem, made_at FROM bigin_file INDEXED BY bigin_file_failed WHERE business_id = :business AND state = 'failed' ORDER BY bigin_id DESC LIMIT ?").bind(SHOWN),
      db.prepare("SELECT EXISTS (SELECT 1 FROM job_bigin WHERE business_id = :business) AS copied"),
    ])) as [
      D1Result<Backup>, D1Result<{ name: string; in_bigin: number | null; saved: number; size_bytes: number }>,
      D1Result<{ name: string; module: string | null; problem: string; made_at: number }>, D1Result<{ copied: number }>,
    ];
    const b = backup.results[0];
    const { files, bytes, saved, failed: wrong, photos, other_bytes } = b ?? { files: 0, bytes: 0, saved: 0, failed: 0, photos: 0, other_bytes: 0 };
    const lines = lists.results.reduce((n, l) => n + l.size_bytes, 0);
    return {
      connected: archive.ready,
      jobsCopied: jobs.results[0]!.copied === 1,
      state: !b ? "new" : b.finished_at !== null ? "done" : b.step === "Ask" ? "counted" : b.stopped ? "stopped" : b.started_at === null ? "counting" : "saving",
      step: b?.step ?? null,
      countedAt: b?.measured_at ?? null,
      finishedAt: b?.finished_at ?? null,
      lastError: b?.last_error ?? null,
      lastErrorAt: b?.last_error_at ?? null,
      files: { all: files, bytes, saved, waiting: Math.max(0, files - saved - wrong), failed: wrong, photos },
      /** Dollars a month for all that is stored once this is saved, the photos that are here already included. */
      cost: storageCost(bytes + lines + other_bytes),
      lists: LISTS.flatMap((name) => lists.results.filter((l) => l.name === name).map((l) => ({ name, inBigin: l.in_bigin, saved: l.saved, bytes: l.size_bytes }))),
      failures: failed.results.map((f) => ({ name: f.name, on: f.module, problem: f.problem, at: f.made_at })),
    };
  };

  r.get("/", async (c) => c.json(await view(c.var.db, c.var.deps.biginArchive)));

  r.post("/:action{count|step|start|stop|retry}", async (c) => {
    const { db, deps } = c.var;
    const archive = deps.biginArchive;
    const now = deps.clock.now();
    const action = c.req.param("action");
    const refuse = (error: string) => c.json({ error }, 409);
    if (action !== "stop" && !archive.ready) return refuse("bigin_not_connected");
    const b = await backupOf(db);
    const open = b && b.finished_at === null && b.step !== "Ask";
    let waiting = false;

    if (action === "count") {
      if (open) return refuse("still_running");
      await clearPages(db, c.env.PHOTOS);
      await db
        .prepare(
          `INSERT INTO bigin_backup (business_id, step) VALUES (:business, 'Count')
           ON CONFLICT (business_id) DO UPDATE SET step = 'Count', place = NULL, part = 0, started_at = NULL, finished_at = NULL, stopped = 0, busy_until = NULL, last_error = NULL, last_error_at = NULL, files = 0, bytes = 0`,
        )
        .bind()
        .run();
    } else if (action === "step") {
      waiting = (await backupStep(db, archive, c.env.PHOTOS, deps.clock)).waiting === true;
    } else if (action === "start") {
      if (b?.stopped && b.finished_at === null) await db.prepare("UPDATE bigin_backup SET stopped = 0, busy_until = NULL WHERE business_id = :business").bind().run();
      else {
        if (b?.step !== "Ask") return refuse(open ? "still_running" : "count_first");
        // Without the jobs there is nothing to hang the photos on.
        if (!(await db.prepare("SELECT 1 FROM job_bigin WHERE business_id = :business LIMIT 1").first())) return refuse("copy_jobs_first");
        await db.prepare("UPDATE bigin_backup SET step = ?, place = NULL, part = 0, started_at = ? WHERE business_id = :business").bind(ARCHIVE_MODULES[0], now).run();
      }
    } else if (action === "stop") {
      if (open) await db.prepare("UPDATE bigin_backup SET stopped = 1 WHERE business_id = :business").bind().run();
    } else {
      if (!b || b.finished_at === null) return refuse("still_running");
      await db.batch([
        db.prepare("UPDATE bigin_file SET state = 'waiting', problem = NULL, tries = 0 WHERE business_id = :business AND state = 'failed'"),
        db.prepare("UPDATE bigin_backup SET step = 'Files', place = NULL, part = 0, finished_at = NULL, failed = 0 WHERE business_id = :business"),
      ]);
    }
    return c.json({ ...(await view(db, archive)), waiting });
  });

  r.get("/lists/:name", async (c) => {
    const name = c.req.param("name");
    const file = LISTS.includes(name) ? await c.env.PHOTOS.get(`${folder(c.var.db)}/lists/${name}`) : null;
    if (!file) return c.json({ error: "not_found" }, 404);
    return new Response(file.body, {
      headers: { "content-type": file.httpMetadata?.contentType ?? "application/octet-stream", "content-length": String(file.size), "content-disposition": `attachment; filename="bigin-${name}"` },
    });
  });

  return r;
}

/** The files from Bigin on a Job that aren't pictures, such as a PDF. They stay when the backup is long done, so they aren't part of it here. */
export async function filesOfJob(db: BusinessDb, jobId: string) {
  const { results } = await db.prepare(`${ON_JOB} ORDER BY f.made_at DESC`).bind(jobId, json([...SHOWN_AS_PHOTO])).all<{ id: string; name: string; at: number }>();
  return results;
}
const ON_JOB = `SELECT f.bigin_id AS id, f.name, f.made_at AS at FROM bigin_file f INDEXED BY bigin_file_belongs_to WHERE f.business_id = :business AND f.state = 'saved'
  AND f.belongs_to IN (SELECT bigin_id FROM job_bigin WHERE job_id = ?1 AND business_id = :business UNION SELECT b.bigin_id FROM visit v CROSS JOIN visit_bigin b ON b.visit_id = v.id WHERE v.job_id = ?1 AND b.business_id = :business)
  AND f.content_type NOT IN (SELECT value FROM json_each(?2))`;

/** The Office's, under /jobs/:id/files. */
export function jobFileRoutes() {
  const r = new Hono<AppContext>();
  r.get("/:id/files", async (c) => {
    const id = c.req.param("id");
    if (!(await c.var.db.prepare("SELECT 1 FROM job WHERE id = ? AND business_id = :business").bind(id).first())) return c.json({ error: "not_found" }, 404);
    return c.json(await filesOfJob(c.var.db, id));
  });
  r.get("/:id/files/:file", async (c) => {
    const db = c.var.db;
    const found = (await filesOfJob(db, c.req.param("id"))).find((f) => f.id === c.req.param("file"));
    const file = found && (await c.env.PHOTOS.get(fileKey(db, found.id)));
    if (!file) return c.json({ error: "not_found" }, 404);
    // Always a download: it is whatever somebody once put in Bigin, so it never opens as a page of this app.
    return new Response(file.body, {
      headers: { "content-type": "application/octet-stream", "content-length": String(file.size), "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(found.name).replace(/['()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16)}`)}` },
    });
  });
  return r;
}
