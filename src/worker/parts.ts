import { Hono } from "hono";
import { isOpen } from "../domain/job-lifecycle";
import { allAt, isPartStatus, mayMove, OPEN_STATUSES, type PartStatus } from "../domain/part-status";
import { partText } from "../domain/part-text";
import type { AppContext } from "./app";
import { requireRole } from "./auth";
import type { BusinessDb } from "./business";
import { selectByIds } from "./by-ids";
import { InvalidPart, parseParts } from "./close-out";
import { applyJobEvent, jobNote, text, type Ctx } from "./jobs";
import { capeTownDate } from "./my";
import { movedTo } from "./part-moves";
import { describeDay } from "./visits";

/** One part on a Job, as the Office sees it (ADR 0025). */
export interface JobPart {
  id: string;
  status: PartStatus;
  partNumber: string;
  description: string;
  quantity: number;
  supplier: string | null;
  /** Of the purchase order in Zoho Books. */
  orderNumber: string | null;
  expectedDate: string | null;
  /** Ordered, and it should have been here by now. */
  late: boolean;
  /** When it came to where it is now. */
  since: number | null;
  /** How often the one that arrived was the wrong part, and what was wrong with the last one. */
  wrong: number;
  wrongNote: string | null;
}

type PartRow = {
  id: string; job_id: string; status: PartStatus; part_number: string; description: string; quantity: number; supplier: string | null; order_number: string | null;
  expected_date: string | null; since: number | null; wrong: number; wrong_note: string | null;
};
/** For a query on `part p`. */
const COLUMNS = `p.id, p.job_id, p.status, p.part_number, p.description, p.quantity, p.supplier, p.order_number, p.expected_date,
  (SELECT at FROM part_event WHERE part_id = p.id ORDER BY rowid DESC LIMIT 1) AS since,
  (SELECT COUNT(*) FROM part_event WHERE part_id = p.id AND wrong = 1) AS wrong,
  (SELECT note FROM part_event WHERE part_id = p.id AND wrong = 1 ORDER BY rowid DESC LIMIT 1) AS wrong_note`;
/** How far along, for ORDER BY. */
const PLACE = `CASE p.status ${OPEN_STATUSES.map((s, i) => `WHEN '${s}' THEN ${i}`).join(" ")} ELSE ${OPEN_STATUSES.length} END`;

const toPart = (r: PartRow, today: string): JobPart => ({
  id: r.id, status: r.status, partNumber: r.part_number, description: r.description, quantity: r.quantity, supplier: r.supplier, orderNumber: r.order_number, expectedDate: r.expected_date,
  late: r.status === "Ordered" && r.expected_date !== null && r.expected_date < today, since: r.since, wrong: r.wrong, wrongNote: r.wrong_note,
});

class Invalid extends Error {}

/** A day, or null for none. */
function date(v: unknown): string | null {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Invalid("invalid_expected_date");
  const d = new Date(`${v}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) throw new Invalid("invalid_expected_date");
  return v;
}
/** What the Office types about an order or a wrong part. */
function short(v: unknown, max: number): string | null {
  const s = text(v);
  if (s !== null && s.length > max) throw new Invalid("too_long");
  return s;
}

/** How far a part is, in the words a Technician sees. No supplier, order number or price: those are the Office's. */
export interface PartOnTheWay {
  partNumber: string;
  description: string;
  quantity: number;
  state: "To order" | "Ordered" | "Here" | "Fitted";
  expectedDate: string | null;
}
const STATE: Record<PartStatus, PartOnTheWay["state"]> = { Needed: "To order", Quoted: "To order", Approved: "To order", Ordered: "Ordered", Arrived: "Here", Fitted: "Fitted" };

/** The parts of each Job for the Technician. A part that is "Here" has to come along to the next Visit. */
export async function partsForTechnician(db: BusinessDb, jobIds: string[]): Promise<Map<string, PartOnTheWay[]>> {
  const out = new Map<string, PartOnTheWay[]>(jobIds.map((id) => [id, []]));
  const [parts] = await selectByIds<[Pick<PartRow, "job_id" | "status" | "part_number" | "description" | "quantity" | "expected_date">[]]>(
    db,
    jobIds,
    "SELECT job_id, status, part_number, description, quantity, expected_date FROM part WHERE job_id IN (:ids) AND business_id = :business ORDER BY rowid",
  );
  for (const p of parts) {
    out.get(p.job_id)!.push({ partNumber: p.part_number, description: p.description, quantity: p.quantity, state: STATE[p.status], expectedDate: p.status === "Ordered" ? p.expected_date : null });
  }
  return out;
}

/** The Job stands where the part that is furthest behind stands. So it goes along once its last part got as far as `moved`, or when a part is taken off. */
async function jobFollows(c: Ctx, jobId: string, moved?: PartStatus) {
  const { results } = await c.var.db.prepare("SELECT status FROM part WHERE job_id = ? AND status != 'Fitted' AND business_id = :business").bind(jobId).all<{ status: PartStatus }>();
  const statuses = results.map((p) => p.status);
  const to = moved ?? OPEN_STATUSES.find((s) => statuses.includes(s));
  if (!to || !allAt(statuses, to)) return;
  if (to === "Quoted") await applyJobEvent(c, jobId, { type: "quoteSent" });
  else if (to === "Approved") await applyJobEvent(c, jobId, { type: "partsApproved" });
  else if (to === "Ordered") await applyJobEvent(c, jobId, { type: "partsOrdered" });
  else if (to === "Arrived") await applyJobEvent(c, jobId, { type: "partsArrived" });
}

const findPart = (db: BusinessDb, id: string) =>
  db.prepare(`SELECT ${COLUMNS}, j.status AS job_status FROM part p JOIN job j ON j.id = p.job_id WHERE p.id = ? AND p.business_id = :business`).bind(id).first<PartRow & { job_status: string }>();
const jobStatus = async (db: BusinessDb, jobId: string) => (await db.prepare("SELECT status FROM job WHERE id = ? AND business_id = :business").bind(jobId).first<{ status: string }>())?.status ?? null;
const inText = (p: PartRow) => partText({ quantity: p.quantity, partNumber: p.part_number, description: p.description });
const refused = (err: Error, c: { json: (body: { error: string }, status: 400) => Response }) => (err instanceof Invalid || err instanceof InvalidPart ? c.json({ error: err.message }, 400) : Promise.reject(err));

/** Routes under /jobs/:jobId/parts. */
export function jobPartRoutes() {
  const r = new Hono<AppContext>();
  r.use("/:jobId/parts", requireRole("office"));
  r.use("/:jobId/parts/*", requireRole("office"));
  r.onError(refused);

  const partsOf = async (c: Ctx, jobId: string) => {
    const { results } = await c.var.db.prepare(`SELECT ${COLUMNS} FROM part p WHERE p.job_id = ? AND p.business_id = :business ORDER BY p.rowid`).bind(jobId).all<PartRow>();
    const today = capeTownDate(c.var.deps.clock.now());
    return results.map((p) => toPart(p, today));
  };

  r.get("/:jobId/parts", async (c) => {
    const jobId = c.req.param("jobId");
    if ((await jobStatus(c.var.db, jobId)) === null) return c.json({ error: "not_found" }, 404);
    return c.json(await partsOf(c, jobId));
  });

  /** A part that the Office lists itself, such as one that the client asked for on the phone. */
  r.post("/:jobId/parts", async (c) => {
    const db = c.var.db;
    const jobId = c.req.param("jobId");
    const status = await jobStatus(db, jobId);
    if (status === null) return c.json({ error: "not_found" }, 404);
    if (!isOpen(status)) return c.json({ error: "job_not_open" }, 400);
    const part = parseParts([(await c.req.json().catch(() => null)) ?? {}])[0]!;
    const id = crypto.randomUUID();
    await db.batch([
      db
        .prepare("INSERT INTO part (id, business_id, job_id, status, part_number, description, quantity) VALUES (?, :business, ?, 'Needed', ?, ?, ?)")
        .bind(id, jobId, part.partNumber, part.description, part.quantity),
      db.prepare("INSERT INTO part_event (id, business_id, part_id, at, by_user, status) VALUES (?, :business, ?, ?, ?, 'Needed')").bind(crypto.randomUUID(), id, c.var.deps.clock.now(), c.var.user.id),
      jobNote(c, jobId, "parts", `Part needed: ${partText(part)}`),
    ]);
    return c.json(await partsOf(c, jobId), 201);
  });

  /**
   * Moves parts that stand in the same place: the ones in `parts`, or all of the Job without that. The Job follows its last part.
   * With `to` Ordered, it can say who from, under which number and for when.
   */
  r.post("/:jobId/parts/move", async (c) => {
    const db = c.var.db;
    const jobId = c.req.param("jobId");
    const status = await jobStatus(db, jobId);
    if (status === null) return c.json({ error: "not_found" }, 404);
    if (!isOpen(status)) return c.json({ error: "job_not_open" }, 400);
    const b = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    const { from, to } = b;
    if (!isPartStatus(from) || !isPartStatus(to) || !mayMove(from, to)) return c.json({ error: "move_not_allowed" }, 400);
    const ids = b.parts === undefined ? null : Array.isArray(b.parts) ? b.parts.filter((id) => typeof id === "string") : [];
    const order = to === "Ordered" && from !== "Arrived" ? { supplier: short(b.supplier, 100), number: short(b.orderNumber, 60), expected: date(b.expectedDate) } : null;

    const which = "part.status = ? AND (? IS NULL OR part.id IN (SELECT value FROM json_each(?)))";
    const values = [from, ids && 1, JSON.stringify(ids ?? [])];
    const { results: moving } = await db.prepare(`SELECT ${COLUMNS} FROM part p WHERE p.job_id = ? AND ${which.replaceAll("part.", "p.")} AND p.business_id = :business ORDER BY p.rowid`).bind(jobId, ...values).all<PartRow>();
    // Somebody else moved it meanwhile, so what this person saw isn't so any more.
    if (moving.length === 0 || (ids && moving.length < new Set(ids).size)) return c.json({ error: "part_moved" }, 409);

    const names = moving.map(inText).join("; ");
    const details = order && [order.supplier && `from ${order.supplier}`, order.number && `order ${order.number}`, order.expected ? `expected ${describeDay(order.expected)}` : "no arrival date yet"].filter(Boolean).join(", ");
    const back = !allAt([to], from);
    await db.batch([
      ...(order ? [db.prepare(`UPDATE part SET supplier = ?, order_number = ?, expected_date = ? WHERE job_id = ? AND ${which} AND business_id = :business`).bind(order.supplier, order.number, order.expected, jobId, ...values)] : []),
      ...movedTo(c, jobId, to, which, values),
      jobNote(c, jobId, "parts", back ? `Parts back to ${to.toLowerCase()}: ${names}` : `Parts ${to.toLowerCase()}: ${names}${details ? ` (${details})` : ""}`),
    ]);
    if (back) await applyJobEvent(c, jobId, from === "Arrived" ? { type: "partsMissing" } : { type: "partsBack", to });
    else await jobFollows(c, jobId, to);
    return c.json({ parts: await partsOf(c, jobId), jobStatus: await jobStatus(db, jobId) });
  });

  return r;
}

const PAGE = 50;

/** Routes for one part, and the list of all that aren't fitted yet. */
export function partRoutes() {
  const r = new Hono<AppContext>();
  r.use("/parts", requireRole("office"));
  r.use("/parts/*", requireRole("office"));
  r.onError(refused);

  /** Every open part of every open Job: late ones first, then by where they stand. */
  r.get("/parts", async (c) => {
    const db = c.var.db;
    const only = c.req.query("status") ?? null;
    if (only !== null && !(OPEN_STATUSES as string[]).includes(only)) return c.json({ error: "unknown_status" }, 400);
    const page = Math.max(1, Math.floor(Number(c.req.query("page") ?? 1)) || 1);
    const today = capeTownDate(c.var.deps.clock.now());
    const OPEN = "p.status != 'Fitted' AND p.business_id = :business AND j.status != 'Closed'";
    const [counts, rows] = await db.batch<any>([
      db.prepare(`SELECT p.status, COUNT(*) AS n FROM part p JOIN job j ON j.id = p.job_id WHERE ${OPEN} GROUP BY p.status`),
      db
        .prepare(
          `SELECT ${COLUMNS}, j.number, cu.name AS customer_name, (SELECT COUNT(*) FROM part s WHERE s.job_id = p.job_id AND s.status = p.status) AS together,
             EXISTS (SELECT 1 FROM job_bigin WHERE job_id = j.id AND here_at IS NULL) AS from_bigin
           FROM part p JOIN job j ON j.id = p.job_id JOIN contact cu ON cu.id = j.customer_id
           WHERE ${OPEN} AND (?1 IS NULL OR p.status = ?1)
           ORDER BY iif(p.status = 'Ordered' AND p.expected_date < ?2, p.expected_date, '9999'), ${PLACE}, iif(p.status = 'Ordered', COALESCE(p.expected_date, '9999'), ''), j.number, p.rowid LIMIT ${PAGE + 1} OFFSET ?3`,
        )
        .bind(only, today, (page - 1) * PAGE),
    ]);
    const list = rows!.results as (PartRow & { number: number; customer_name: string; together: number; from_bigin: number })[];
    return c.json({
      counts: Object.fromEntries(OPEN_STATUSES.map((s) => [s, (counts!.results as { status: string; n: number }[]).find((x) => x.status === s)?.n ?? 0])),
      parts: list.slice(0, PAGE).map((p) => ({ ...toPart(p, today), jobId: p.job_id, jobNumber: p.number, customerName: p.customer_name, together: p.together, fromBigin: p.from_bigin === 1 })),
      page,
      more: list.length > PAGE,
    });
  });

  /** The details of a part, which don't move it. */
  r.patch("/parts/:id", async (c) => {
    const db = c.var.db;
    const now = await findPart(db, c.req.param("id"));
    if (!now) return c.json({ error: "not_found" }, 404);
    if (!isOpen(now.job_status)) return c.json({ error: "job_not_open" }, 400);
    const b = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    const part = parseParts([{ partNumber: now.part_number, description: now.description, quantity: now.quantity, ...b }])[0]!;
    const supplier = "supplier" in b ? short(b.supplier, 100) : now.supplier;
    const orderNumber = "orderNumber" in b ? short(b.orderNumber, 60) : now.order_number;
    const expected = "expectedDate" in b ? date(b.expectedDate) : now.expected_date;
    const wrongNote = "wrongNote" in b && now.wrong > 0 ? short(b.wrongNote, 500) : now.wrong_note;

    const lines: string[] = [];
    const changed = (word: string, was: string | null, is: string | null) => was !== is && lines.push(`${word}: ${was || "not set"} → ${is || "not set"}`);
    changed("Part", inText(now), partText(part));
    changed("Supplier", now.supplier, supplier);
    changed("Order number", now.order_number, orderNumber);
    changed("Expected", now.expected_date && describeDay(now.expected_date), expected && describeDay(expected));
    changed("What was wrong", now.wrong_note, wrongNote);
    if (lines.length > 0) {
      await db.batch([
        db
          .prepare("UPDATE part SET part_number = ?, description = ?, quantity = ?, supplier = ?, order_number = ?, expected_date = ? WHERE id = ? AND business_id = :business")
          .bind(part.partNumber, part.description, part.quantity, supplier, orderNumber, expected, now.id),
        db.prepare("UPDATE part_event SET note = ? WHERE id = (SELECT id FROM part_event WHERE part_id = ? AND wrong = 1 AND business_id = :business ORDER BY rowid DESC LIMIT 1) AND business_id = :business").bind(wrongNote, now.id),
        jobNote(c, now.job_id, "parts", [`Part changed: ${inText(now)}`, ...lines].join("\n")),
      ]);
    }
    return c.json(toPart((await findPart(db, now.id))!, capeTownDate(c.var.deps.clock.now())));
  });

  /** The one that arrived is the wrong part: it is needed again. */
  r.post("/parts/:id/wrong", async (c) => {
    const db = c.var.db;
    const now = await findPart(db, c.req.param("id"));
    if (!now) return c.json({ error: "not_found" }, 404);
    if (!isOpen(now.job_status)) return c.json({ error: "job_not_open" }, 400);
    const note = short((((await c.req.json().catch(() => null)) ?? {}) as { note?: unknown }).note, 500);
    if (now.status !== "Arrived") return c.json({ error: "part_moved" }, 409);
    const event = crypto.randomUUID();
    await db.batch([
      db
        .prepare("INSERT INTO part_event (id, business_id, part_id, at, by_user, status, wrong, note) SELECT ?, :business, id, ?, ?, 'Needed', 1, ? FROM part WHERE id = ? AND status = 'Arrived' AND business_id = :business")
        .bind(event, c.var.deps.clock.now(), c.var.user.id, note, now.id),
      db.prepare("UPDATE part SET status = 'Needed' WHERE id = ? AND EXISTS (SELECT 1 FROM part_event WHERE id = ?) AND business_id = :business").bind(now.id, event),
      jobNote(c, now.job_id, "parts", [`Wrong part: ${inText(now)}`, note].filter(Boolean).join(". "), "changes() > 0"),
    ]);
    await applyJobEvent(c, now.job_id, { type: "partsMissing" });
    return c.json({ part: toPart((await findPart(db, now.id))!, capeTownDate(c.var.deps.clock.now())), jobStatus: await jobStatus(db, now.job_id) });
  });

  /** For a part that was listed by mistake. One in a report goes by correcting that report. */
  r.delete("/parts/:id", async (c) => {
    const db = c.var.db;
    const now = await findPart(db, c.req.param("id"));
    if (!now) return c.json({ error: "not_found" }, 404);
    if (!isOpen(now.job_status)) return c.json({ error: "job_not_open" }, 400);
    const [gone] = await db.batch([
      db.prepare("DELETE FROM part WHERE id = ? AND NOT EXISTS (SELECT 1 FROM part_event WHERE part_id = part.id AND visit_id IS NOT NULL) AND business_id = :business").bind(now.id),
      jobNote(c, now.job_id, "parts", `Part removed: ${inText(now)}`, "changes() > 0"),
    ]);
    if ((gone?.meta.changes ?? 0) === 0) return c.json({ error: "part_in_report" }, 409);
    await jobFollows(c, now.job_id);
    return c.json({ ok: true });
  });

  return r;
}
