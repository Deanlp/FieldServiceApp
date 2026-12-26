import { Hono } from "hono";
import type { AppContext } from "./app";
import { requireOwner } from "./auth";
import { listKey } from "./book-links";
import type { BusinessDb } from "./business";
import { sha256Hex } from "./crypto";
import { SWITCHED } from "./job-numbers";

/**
 * Clears what was made while trying the app out, once, before real records come in (#100, ADR 0032). It deletes every job and contact there is, so
 * it has to be impossible once any of them is real. The app can't tell a made-up name from a real one. What it can do:
 *
 * - it works once, and not at all when something came from Bigin or Zoho Books, or when there is more than anybody makes for a try-out;
 * - the owner sees every job and contact by name, and says that all of them are made up. Only that list goes;
 * - the records go in one step that looks at all of this again, so either everything goes or nothing does.
 */

/** More than this, and people are working in the app. */
export const MOST = { jobs: 50, contacts: 100 };

const CLEARED = "test_records_cleared";
interface Cleared { run: string; at: number; by: string; jobs: number; contacts: number; photos: number }

const has = (table: string, where = "1") => `EXISTS (SELECT 1 FROM ${table} WHERE business_id = :business AND ${where})`;
const countOf = (table: string) => `(SELECT COUNT(*) FROM ${table} WHERE business_id = :business)`;

/** Why nothing can be cleared any more, or null. A check of Bigin adds nothing, so that isn't a reason. */
const REAL = `CASE
  WHEN ${has("app_setting", `key = '${CLEARED}'`)} THEN 'cleared'
  WHEN ${has("app_setting", "key = 'bigin_copy_on'")} OR ${has("bigin_run", "trial = 0")} OR ${has("contact_bigin")} OR ${has("job_bigin")} OR ${has("bigin_backup")} OR ${has("bigin_file")} OR ${SWITCHED} THEN 'bigin'
  WHEN ${has("book_number", "zoho_id IS NOT NULL")} OR EXISTS (SELECT 1 FROM contact_sync s JOIN contact c ON c.id = s.contact_id WHERE c.business_id = :business AND s.external_id IS NOT NULL) THEN 'books'
  WHEN ${countOf("job")} > ${MOST.jobs} OR ${countOf("contact")} > ${MOST.contacts} THEN 'too_many' END`;
type Reason = "cleared" | "bigin" | "books" | "too_many";

/** What goes, in an order in which nothing points at something that is gone. The steps of a part, and everything of a contact, go along with it. */
const TABLES = ["todo", "job_assigned", "client_message", "book_number", "part", "photo", "visit_before", "visit", "job_event", "job", "contact"];
/** What makes the list another one than the owner saw. */
const COUNTED = ["job", "contact", "visit", "photo", "todo", "client_message"] as const;

/** Whether there is something that the owner could still clear. The copy from Bigin asks, because after its start it is too late. */
export const testRecordsLeft = async (db: BusinessDb) =>
  (await db.prepare(`SELECT (${REAL}) IS NULL AND (${has("job")} OR ${has("contact")}) AS yes`).first<{ yes: number }>())!.yes === 1;

async function look(db: BusinessDb) {
  const state = (await db
    .prepare(`SELECT ${REAL} AS reason, (SELECT value FROM app_setting WHERE business_id = :business AND key = '${CLEARED}') AS cleared, ${COUNTED.map((t) => `${countOf(t)} AS ${t}`).join(", ")}`)
    .first<{ reason: Reason | null; cleared: string | null } & Record<(typeof COUNTED)[number], number>>())!;
  const counts = COUNTED.map((t) => state[t]);
  if (state.reason) return { state, counts, jobs: [], contacts: [], seen: null };
  const [jobs, contacts] = (await db.batch([
    db.prepare("SELECT j.id, j.number, c.name, j.appliance_type AS what FROM job j JOIN contact c ON c.id = j.customer_id WHERE j.business_id = :business ORDER BY j.number"),
    db.prepare("SELECT id, name, kind, updated_at FROM contact WHERE business_id = :business ORDER BY name, id"),
  ])) as [D1Result<{ id: string; number: number; name: string; what: string }>, D1Result<{ id: string; name: string; kind: string; updated_at: number }>];
  return { state, counts, jobs: jobs.results, contacts: contacts.results, seen: await sha256Hex(JSON.stringify([counts, jobs.results, contacts.results])) };
}

/** Owner-only, at /test-records. */
export function testRecordRoutes() {
  const r = new Hono<AppContext>();
  r.use(requireOwner);

  const view = async (db: BusinessDb) => {
    const { state, jobs, contacts, seen } = await look(db);
    const done = state.cleared === null ? null : (JSON.parse(state.cleared) as Cleared);
    return {
      closed: state.reason,
      cleared: done && {
        at: done.at, jobs: done.jobs, contacts: done.contacts, photos: done.photos,
        by: (await db.prepare("SELECT name FROM app_user WHERE id = ? AND business_id = :business").bind(done.by).first<{ name: string }>())?.name ?? "",
      },
      jobs: jobs.map((j) => ({ number: j.number, name: j.name, what: j.what })),
      contacts: contacts.map((c) => ({ id: c.id, name: c.name, company: c.kind !== "person" })),
      photos: state.photo, todos: state.todo, messages: state.client_message, seen,
    };
  };

  r.get("/", async (c) => c.json(await view(c.var.db)));

  r.post("/clear", async (c) => {
    const { db, deps, user } = c.var;
    const b = ((await c.req.json().catch(() => null)) ?? {}) as { seen?: unknown; allMadeUp?: unknown };
    const { state, counts, seen } = await look(db);
    if (state.reason) return c.json({ error: `closed_${state.reason}` }, 409);
    if (b.allMadeUp !== true) return c.json({ error: "say_all_made_up" }, 400);
    if (b.seen !== seen) return c.json({ error: "changed_meanwhile" }, 409);
    if (state.job + state.contact + state.todo === 0) return c.json({ error: "nothing_to_clear" }, 409);

    // The files first (ADR 0031). When it stops after that, the same button does it all again.
    const { results: photos } = await db.prepare("SELECT r2_key FROM photo WHERE business_id = :business").all<{ r2_key: string }>();
    const keys = [...photos.map((p) => p.r2_key), listKey(db)];
    for (let i = 0; i < keys.length; i += 1000) await c.env.PHOTOS.delete(keys.slice(i, i + 1000));

    const run: Cleared = { run: crypto.randomUUID(), at: deps.clock.now(), by: user.id, jobs: state.job, contacts: state.contact, photos: photos.length };
    const value = JSON.stringify(run);
    /** Only when the first line went in, which it does when nothing has changed. */
    const mine = `EXISTS (SELECT 1 FROM app_setting WHERE business_id = :business AND key = '${CLEARED}' AND value = ?)`;
    const [marked] = await db.batch([
      db
        .prepare(`INSERT INTO app_setting (business_id, key, value) SELECT :business, '${CLEARED}', ? WHERE (${REAL}) IS NULL AND ${COUNTED.map((t) => `${countOf(t)} = ?`).join(" AND ")}`)
        .bind(value, ...counts),
      // A list of old records that nobody approved names records that are gone now.
      db.prepare(`DELETE FROM clean_up WHERE business_id = :business AND approved_at IS NULL AND ${mine}`).bind(value),
      ...TABLES.map((t) =>
        db.prepare(`DELETE FROM ${t} WHERE ${t === "job_event" ? "job_id IN (SELECT id FROM job WHERE business_id = :business)" : "business_id = :business"} AND ${mine}`).bind(value),
      ),
    ]);
    if (marked!.meta.changes === 0) return c.json({ error: "changed_meanwhile" }, 409);
    return c.json(await view(db));
  });

  return r;
}
