import { Hono } from "hono";
import { isOpen, type JobStatus } from "../domain/job-lifecycle";
import type { AppContext } from "./app";
import { requireRole, type Role } from "./auth";
import type { BusinessDb } from "./business";
import { jobIdOf, jobNote, loadJob, text } from "./jobs";
import { capeTownDate } from "./my";

/** What one person has to do, as the Office sees it. */
export interface Todo {
  id: string;
  what: string;
  who: { id: string; name: string };
  /** The day it has to be done by. */
  due: string | null;
  jobNumber: number | null;
  madeBy: string;
  doneBy: string | null;
  doneAt: number | null;
}

class Invalid extends Error {}
const fail = (code: string): never => {
  throw new Invalid(code);
};

const whatOf = (v: unknown) => {
  const what = text(v) ?? fail("what_required")!;
  return what.length > 500 ? fail("too_long") : what;
};
function dueOf(v: unknown): string | null {
  const due = text(v);
  if (due === null) return null;
  const d = new Date(`${due}T00:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(due) && !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === due ? due : fail("invalid_date");
}
/** Somebody who can sign in. */
async function personOf(db: BusinessDb, id: unknown) {
  const person = typeof id === "string" ? await db.prepare("SELECT id, name FROM app_user WHERE id = ? AND active = 1 AND is_system = 0 AND business_id = :business").bind(id).first<{ id: string; name: string }>() : null;
  return person ?? fail("person_required")!;
}
/** A job by its number ("AR9010") or its id. */
async function jobOf(db: BusinessDb, v: unknown): Promise<string | null> {
  const ref = text(v);
  return ref === null ? null : ((await jobIdOf(db, ref)) ?? fail("job_not_found"));
}

const TODO_SELECT = `SELECT t.id, t.what, t.for_user, u.name AS for_name, t.due, j.number, t.made_by, m.name AS made_name, d.name AS done_name, t.done_at
  FROM todo t JOIN app_user u ON u.id = t.for_user JOIN app_user m ON m.id = t.made_by LEFT JOIN app_user d ON d.id = t.done_by LEFT JOIN job j ON j.id = t.job_id
  WHERE t.business_id = :business`;
type Row = { id: string; what: string; for_user: string; for_name: string; due: string | null; number: number | null; made_by: string; made_name: string; done_name: string | null; done_at: number | null };
const toTodo = (r: Row): Todo => ({
  id: r.id, what: r.what, who: { id: r.for_user, name: r.for_name }, due: r.due, jobNumber: r.number, madeBy: r.made_name, doneBy: r.done_name, doneAt: r.done_at,
});
/** Overdue ones first, then the ones with a day, and then the others. */
const SOONEST = "t.due IS NULL, t.due, t.made_at, t.rowid";

/** The Office's, under /todos. */
export function todoRoutes() {
  const r = new Hono<AppContext>();
  r.use(requireRole("office"));
  r.onError((err, c) => (err instanceof Invalid ? c.json({ error: err.message }, 400) : Promise.reject(err)));

  /** What is still open, and what was ticked off last. With `job`, only those of that Job. */
  r.get("/", async (c) => {
    const job = c.req.query("job") ?? null;
    const [open, done] = await c.var.db.batch<Row>([
      c.var.db.prepare(`${TODO_SELECT} AND t.done_at IS NULL AND (?1 IS NULL OR t.job_id = ?1) ORDER BY ${SOONEST} LIMIT 500`).bind(job),
      c.var.db.prepare(`${TODO_SELECT} AND t.done_at IS NOT NULL AND (?1 IS NULL OR t.job_id = ?1) ORDER BY t.done_at DESC, t.rowid DESC LIMIT 30`).bind(job),
    ]);
    return c.json({ open: open!.results.map(toTodo), done: done!.results.map(toTodo) });
  });

  r.post("/", async (c) => {
    const db = c.var.db;
    const b = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    const [what, person, due, job] = [whatOf(b.what), await personOf(db, b.who), dueOf(b.due), await jobOf(db, b.job)];
    const id = crypto.randomUUID();
    await db
      .prepare("INSERT INTO todo (id, business_id, what, for_user, due, job_id, made_by, made_at) VALUES (?, :business, ?, ?, ?, ?, ?, ?)")
      .bind(id, what, person.id, due, job, c.var.user.id, c.var.deps.clock.now())
      .run();
    return c.json({ id }, 201);
  });

  /** Changes what is sent. `done` ticks it off, or opens it again. */
  r.patch("/:id", async (c) => {
    const db = c.var.db;
    const id = c.req.param("id");
    const was = await db.prepare("SELECT what, for_user, due, job_id FROM todo WHERE id = ? AND business_id = :business").bind(id).first<{ what: string; for_user: string; due: string | null; job_id: string | null }>();
    if (!was) return c.json({ error: "not_found" }, 404);
    const b = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    // Somebody whose login was switched off since keeps what they have, until it is given to somebody else.
    const who = b.who === undefined || b.who === was.for_user ? was.for_user : (await personOf(db, b.who)).id;
    await db
      .prepare("UPDATE todo SET what = ?, for_user = ?, due = ?, job_id = ? WHERE id = ? AND business_id = :business")
      .bind("what" in b ? whatOf(b.what) : was.what, who, "due" in b ? dueOf(b.due) : was.due, "job" in b ? await jobOf(db, b.job) : was.job_id, id)
      .run();
    if (typeof b.done === "boolean") await (b.done ? tick(db, id, c.var.user.id, c.var.deps.clock.now()) : untick(db, id)).run();
    return c.json({ ok: true });
  });

  r.delete("/:id", async (c) => {
    const gone = await c.var.db.prepare("DELETE FROM todo WHERE id = ? AND business_id = :business").bind(c.req.param("id")).run();
    return gone.meta.changes > 0 ? c.json({ ok: true }) : c.json({ error: "not_found" }, 404);
  });

  return r;
}

/** Whoever ticked it off first stays the one who did. */
const tick = (db: BusinessDb, id: string, by: string, at: number) => db.prepare("UPDATE todo SET done_by = ?, done_at = ? WHERE id = ? AND done_at IS NULL AND business_id = :business").bind(by, at, id);
const untick = (db: BusinessDb, id: string) => db.prepare("UPDATE todo SET done_by = NULL, done_at = NULL WHERE id = ? AND business_id = :business").bind(id);

/** Somebody's own, under /my/todos. */
export function myTodoRoutes() {
  const r = new Hono<AppContext>();
  r.onError((err, c) => (err instanceof Invalid ? c.json({ error: err.message }, 400) : Promise.reject(err)));

  /** Since midnight in Cape Town. What was ticked off today still shows, so that a slip of the thumb can be put right. */
  const midnight = (now: number) => Date.parse(`${capeTownDate(now)}T00:00:00+02:00`);

  r.get("/todos", async (c) => {
    const { results } = await c.var.db
      .prepare(`${TODO_SELECT} AND t.for_user = ?1 AND (t.done_at IS NULL OR (t.done_at >= ?2 AND t.done_by = ?1)) ORDER BY ${SOONEST}`)
      .bind(c.var.user.id, midnight(c.var.deps.clock.now()))
      .all<Row>();
    return c.json(results.map((t) => ({ id: t.id, what: t.what, due: t.due, jobNumber: t.number, by: t.made_by === t.for_user ? null : t.made_name, done: t.done_at !== null })));
  });

  /** For themselves. It never names a Job, because a to-do lets a Technician open one. */
  r.post("/todos", async (c) => {
    const b = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    const id = crypto.randomUUID();
    await c.var.db
      .prepare("INSERT INTO todo (id, business_id, what, for_user, due, made_by, made_at) VALUES (?1, :business, ?2, ?3, ?4, ?3, ?5)")
      .bind(id, whatOf(b.what), c.var.user.id, dueOf(b.due), c.var.deps.clock.now())
      .run();
    return c.json({ id }, 201);
  });

  /** Ticks it off with {done: true}. {done: false} takes that back, on the same day only: an old to-do shouldn't open its Job again. */
  r.patch("/todos/:id", async (c) => {
    const db = c.var.db;
    const me = c.var.user.id;
    const now = c.var.deps.clock.now();
    const id = c.req.param("id");
    const mine = await db.prepare("SELECT done_at, done_by FROM todo WHERE id = ? AND for_user = ? AND business_id = :business").bind(id, me).first<{ done_at: number | null; done_by: string | null }>();
    if (!mine) return c.json({ error: "not_found" }, 404);
    const { done } = ((await c.req.json().catch(() => null)) ?? {}) as { done?: unknown };
    if (typeof done !== "boolean") return c.json({ error: "invalid_todo" }, 400);
    if (!done && mine.done_at !== null && (mine.done_by !== me || mine.done_at < midnight(now))) return c.json({ error: "todo_not_editable" }, 400);
    await (done ? tick(db, id, me, now) : untick(db, id)).run();
    return c.json({ ok: true });
  });

  return r;
}

/** Everybody who can sign in, by name, to choose somebody from. */
export function staffRoutes() {
  const r = new Hono<AppContext>();
  r.use(requireRole("office"));
  r.get("/", async (c) => {
    const { results } = await c.var.db.prepare("SELECT id, name, role FROM app_user WHERE active = 1 AND is_system = 0 AND business_id = :business ORDER BY name, id").all<{ id: string; name: string; role: Role }>();
    return c.json(results);
  });
  return r;
}

/** Who a Job is assigned to, under /jobs/:id/assigned. They see it without a Visit, for as long as it is open. */
export function jobAssignedRoutes() {
  const r = new Hono<AppContext>();
  r.use(requireRole("office"));
  r.onError((err, c) => (err instanceof Invalid ? c.json({ error: err.message }, 400) : Promise.reject(err)));

  /** {who: id}, or {who: null} for nobody. */
  r.put("/:id/assigned", async (c) => {
    const db = c.var.db;
    const job = await loadJob(c, c.req.param("id"));
    if (!job) return c.json({ error: "not_found" }, 404);
    if (!isOpen(job.status as JobStatus)) return c.json({ error: "job_not_open" }, 400);
    const { who } = ((await c.req.json().catch(() => null)) ?? {}) as { who?: unknown };
    const person = who === null ? null : await personOf(db, who);
    if (person?.id !== job.assignedTo?.id) {
      await db.batch([
        person
          ? db.prepare("INSERT INTO job_assigned (job_id, business_id, user_id) VALUES (?, :business, ?) ON CONFLICT (job_id) DO UPDATE SET user_id = excluded.user_id").bind(job.id, person.id)
          : db.prepare("DELETE FROM job_assigned WHERE job_id = ? AND business_id = :business").bind(job.id),
        jobNote(c, job.id, "edit", `Assigned to: ${job.assignedTo?.name ?? "nobody"} → ${person?.name ?? "nobody"}`, "changes() > 0"),
      ]);
    }
    return c.json(await loadJob(c, job.id));
  });

  return r;
}
