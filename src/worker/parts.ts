import { Hono } from "hono";
import { isOpen } from "../domain/job-lifecycle";
import { partText } from "../domain/part-text";
import type { AppContext } from "./app";
import { requireRole } from "./auth";
import type { BusinessDb } from "./business";
import { selectByIds } from "./by-ids";
import { InvalidPart, parseParts } from "./close-out";
import { applyJobEvent, NOT_WRONG, recordJobNote, type Ctx } from "./jobs";
import { capeTownDate } from "./my";
import { describeDay } from "./visits";

export interface PartOrder {
  id: string;
  jobId: string;
  supplier: string;
  supplierRef: string | null;
  partNumber: string;
  description: string;
  quantity: number;
  orderDate: string;
  expectedDate: string | null;
  arrivedAt: number | null;
  /** The Technician said that it was the wrong part. It is needed again. */
  wrong?: true;
}

type OrderRow = {
  id: string; job_id: string; supplier: string; supplier_ref: string | null; part_number: string; description: string;
  quantity: number; order_date: string; expected_date: string | null; arrived_at: number | null; wrong?: number;
};
const toOrder = (r: OrderRow): PartOrder => ({
  id: r.id, jobId: r.job_id, supplier: r.supplier, supplierRef: r.supplier_ref, partNumber: r.part_number, description: r.description,
  quantity: r.quantity, orderDate: r.order_date, expectedDate: r.expected_date, arrivedAt: r.arrived_at, ...(r.wrong === 1 && { wrong: true as const }),
});

class Invalid extends Error {}

function validDate(v: unknown, error = "invalid_date"): string {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Invalid(error);
  const d = new Date(`${v}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) throw new Invalid(error);
  return v;
}
const text = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);

const ORDER_COLUMNS = "id, job_id, supplier, supplier_ref, part_number, description, quantity, order_date, expected_date, arrived_at";

type NeededPart = { id: string; partNumber: string; description: string; quantity: number };

/** What is ordered and what is still needed, for each Job. */
async function partsForJobs(db: BusinessDb, jobIds: string[]): Promise<Map<string, { orders: PartOrder[]; needed: NeededPart[] }>> {
  const out = new Map(jobIds.map((id) => [id, { orders: [] as PartOrder[], needed: [] as NeededPart[] }]));
  const [orders, needed] = await selectByIds<[OrderRow[], { id: string; job_id: string; part_number: string; description: string; quantity: number }[]]>(
    db,
    jobIds,
    `SELECT ${ORDER_COLUMNS}, NOT ${NOT_WRONG} AS wrong FROM part_order WHERE job_id IN (:ids) AND business_id = :business ORDER BY created_at, rowid`,
    `SELECT vp.id, v.job_id, vp.part_number, vp.description, vp.quantity FROM visit_part vp JOIN visit v ON v.id = vp.visit_id
     WHERE v.job_id IN (:ids) AND v.business_id = :business AND vp.kind = 'needed' AND vp.part_order_id IS NULL ORDER BY v.date, v.position, vp.position`,
  );
  for (const o of orders) out.get(o.job_id)!.orders.push(toOrder(o));
  for (const n of needed) out.get(n.job_id)!.needed.push({ id: n.id, partNumber: n.part_number, description: n.description, quantity: n.quantity });
  return out;
}

/** How far a part is, in the words a Technician sees. No supplier, reference or price: those are the Office's. */
export interface PartOnTheWay {
  partNumber: string;
  description: string;
  quantity: number;
  state: "To order" | "Ordered" | "Here" | "Fitted" | "Wrong part";
  expectedDate: string | null;
}

/** The parts of each Job for the Technician. A part that is "Here" has to come along to the next Visit. */
export async function partsForTechnician(db: BusinessDb, jobIds: string[]): Promise<Map<string, PartOnTheWay[]>> {
  const parts = await partsForJobs(db, jobIds);
  const [used] = await selectByIds<[{ order_id: string }[]]>(
    db,
    jobIds,
    "SELECT vp.part_order_id AS order_id FROM visit_part vp JOIN visit v ON v.id = vp.visit_id WHERE v.job_id IN (:ids) AND v.business_id = :business AND vp.kind = 'used' AND vp.part_order_id IS NOT NULL",
  );
  const fitted = new Set(used.map((p) => p.order_id));
  const state = (o: PartOrder): PartOnTheWay["state"] => (o.wrong ? "Wrong part" : o.arrivedAt === null ? "Ordered" : fitted.has(o.id) ? "Fitted" : "Here");
  return new Map(
    [...parts].map(([jobId, { orders, needed }]) => [
      jobId,
      [
        ...orders.map((o) => ({
          partNumber: o.partNumber, description: o.description, quantity: o.quantity, expectedDate: o.arrivedAt === null ? o.expectedDate : null,
          state: state(o),
        })),
        ...needed.map((n) => ({ partNumber: n.partNumber, description: n.description, quantity: n.quantity, expectedDate: null, state: "To order" as const })),
      ],
    ]),
  );
}

const neededParts = async (db: BusinessDb, jobId: string) => (await partsForJobs(db, [jobId])).get(jobId)!.needed;
const ordersFor = async (db: BusinessDb, jobId: string) => (await partsForJobs(db, [jobId])).get(jobId)!.orders;

/** A wrong part doesn't count: it is needed again, or a new one is ordered. */
const allIn = (orders: PartOrder[]) => orders.some((o) => !o.wrong) && orders.every((o) => o.wrong || o.arrivedAt !== null);

/** Once every part is here and nothing still has to be ordered, the Job can be booked again. */
async function moveWhenPartsAreIn(c: Ctx, jobId: string) {
  const { orders, needed } = (await partsForJobs(c.var.db, [jobId])).get(jobId)!;
  if (allIn(orders) && needed.length === 0) await applyJobEvent(c, jobId, { type: "partsArrived" });
}

/** Routes under /jobs/:jobId/parts-orders. */
export function jobPartRoutes() {
  const r = new Hono<AppContext>();
  r.use(requireRole("office"));
  r.onError((err, c) => (err instanceof Invalid || err instanceof InvalidPart ? c.json({ error: err.message }, 400) : Promise.reject(err)));

  r.get("/:jobId/parts-orders", async (c) => {
    const jobId = c.req.param("jobId");
    const exists = await c.var.db.prepare("SELECT 1 FROM job WHERE id = ? AND business_id = :business").bind(jobId).first();
    if (!exists) return c.json({ error: "not_found" }, 404);
    const orders = await ordersFor(c.var.db, jobId);
    return c.json({ orders, needed: await neededParts(c.var.db, jobId), partsIn: allIn(orders) });
  });

  r.post("/:jobId/parts-orders", async (c) => {
    const db = c.var.db;
    const jobId = c.req.param("jobId");
    const job = await db.prepare("SELECT status FROM job WHERE id = ? AND business_id = :business").bind(jobId).first<{ status: string }>();
    if (!job) return c.json({ error: "not_found" }, 404);
    if (!isOpen(job.status)) return c.json({ error: "job_not_open" }, 400);

    const b = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, any>;
    const supplier = text(b.supplier, 100) ?? (() => { throw new Invalid("supplier_required"); })();
    const today = capeTownDate(c.var.deps.clock.now());
    const orderDate = b.orderDate === undefined || b.orderDate === null ? today : validDate(b.orderDate);
    const expectedDate = b.expectedDate === undefined || b.expectedDate === null ? null : validDate(b.expectedDate);
    if (expectedDate !== null && expectedDate < orderDate) throw new Invalid("invalid_expected_date");
    const rawParts = Array.isArray(b.parts) ? b.parts : [];
    if (rawParts.length === 0) throw new Invalid("invalid_part");
    const parts = rawParts.map((p: Record<string, unknown>) => ({ ...parseParts([p])[0]!, visitPartId: typeof p.visitPartId === "string" ? p.visitPartId : null }));

    const open = new Set((await neededParts(db, jobId)).map((n) => n.id));
    for (const p of parts) if (p.visitPartId !== null && !open.has(p.visitPartId)) throw new Invalid("unknown_needed_part");

    const supplierRef = text(b.supplierRef, 60);
    const now = c.var.deps.clock.now();
    const ids = parts.map(() => crypto.randomUUID());
    await db.batch([
      ...parts.map((p, i) =>
        db
          .prepare(
            `INSERT INTO part_order (id, business_id, job_id, supplier, supplier_ref, part_number, description, quantity, order_date, expected_date, created_at, created_by)
             VALUES (?, :business, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(ids[i], jobId, supplier, supplierRef, p.partNumber, p.description, p.quantity, orderDate, expectedDate, now, c.var.user.id),
      ),
      // On a Job from Bigin, the real order takes the place of the one "Parts from Bigin".
      db.prepare("UPDATE job_bigin SET part_status = NULL WHERE job_id = ? AND business_id = :business").bind(jobId),
      ...parts.flatMap((p, i) => (p.visitPartId ? [db.prepare("UPDATE visit_part SET part_order_id = ? WHERE id = ? AND business_id = :business").bind(ids[i], p.visitPartId)] : [])),
    ]);

    const when = expectedDate ? `expected ${describeDay(expectedDate)}` : "no arrival date yet";
    await recordJobNote(c, jobId, "parts", `Parts ordered from ${supplier}: ${parts.map(partText).join("; ")} (${when})`);
    await applyJobEvent(c, jobId, { type: "partsOrdered" });

    const [orders] = await selectByIds<[OrderRow[]]>(db, ids, `SELECT ${ORDER_COLUMNS} FROM part_order WHERE id IN (:ids) AND business_id = :business ORDER BY rowid`);
    return c.json({ orders: orders.map(toOrder) }, 201);
  });

  return r;
}

/** Routes for single order lines and the list of Jobs waiting for parts. */
export function partRoutes() {
  const r = new Hono<AppContext>();
  r.use(requireRole("office"));
  r.onError((err, c) => (err instanceof Invalid ? c.json({ error: err.message }, 400) : Promise.reject(err)));

  r.patch("/parts-orders/:id", async (c) => {
    const db = c.var.db;
    const row = await db.prepare(`SELECT ${ORDER_COLUMNS} FROM part_order WHERE id = ? AND business_id = :business`).bind(c.req.param("id")).first<OrderRow>();
    if (!row) return c.json({ error: "not_found" }, 404);
    const b = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, any>;

    let expected = row.expected_date;
    if (b.expectedDate !== undefined) {
      expected = b.expectedDate === null ? null : validDate(b.expectedDate, "invalid_expected_date");
      if (expected !== null && expected < row.order_date) throw new Invalid("invalid_expected_date");
    }
    const supplierRef = b.supplierRef !== undefined ? text(b.supplierRef, 60) : row.supplier_ref;
    const now = c.var.deps.clock.now();
    let arrivedAt = row.arrived_at;
    if (b.arrived === true && arrivedAt === null) arrivedAt = now;
    if (b.arrived === false) arrivedAt = null;

    await db.prepare("UPDATE part_order SET expected_date = ?, supplier_ref = ?, arrived_at = ? WHERE id = ? AND business_id = :business").bind(expected, supplierRef, arrivedAt, row.id).run();

    const orders = await ordersFor(db, row.job_id);
    const line = toOrder({ ...row, expected_date: expected, supplier_ref: supplierRef, arrived_at: arrivedAt });
    const partsIn = allIn(orders);
    if (row.arrived_at === null && arrivedAt !== null) {
      await recordJobNote(c, row.job_id, "parts", `Parts arrived: ${partText(line)}.`);
      await moveWhenPartsAreIn(c, row.job_id);
    } else if (row.arrived_at !== null && arrivedAt === null) {
      await recordJobNote(c, row.job_id, "parts", `Parts arrival taken back: ${partText(line)}.`);
      await applyJobEvent(c, row.job_id, { type: "partsMissing" });
    }
    if (expected !== row.expected_date) {
      await recordJobNote(c, row.job_id, "parts", `Expected arrival changed: ${partText(line)} from ${row.expected_date ? describeDay(row.expected_date) : "no date"} to ${expected ? describeDay(expected) : "no date"}`);
    }
    return c.json({ order: line, partsIn });
  });

  r.delete("/parts-orders/:id", async (c) => {
    const db = c.var.db;
    const row = await db.prepare(`SELECT ${ORDER_COLUMNS} FROM part_order WHERE id = ? AND business_id = :business`).bind(c.req.param("id")).first<OrderRow>();
    if (!row) return c.json({ error: "not_found" }, 404);
    await db.batch([
      db.prepare("UPDATE visit_part SET part_order_id = NULL WHERE part_order_id = ? AND business_id = :business").bind(row.id),
      db.prepare("UPDATE visit_part SET wrong_order_id = NULL WHERE wrong_order_id = ? AND business_id = :business").bind(row.id),
      db.prepare("DELETE FROM part_order WHERE id = ? AND business_id = :business").bind(row.id),
    ]);
    await recordJobNote(c, row.job_id, "parts", `Parts order line removed: ${partText(toOrder(row))} from ${row.supplier}`);
    await moveWhenPartsAreIn(c, row.job_id);
    return c.json({ ok: true });
  });

  r.get("/parts/awaiting", async (c) => {
    const db = c.var.db;
    const today = capeTownDate(c.var.deps.clock.now());
    const { results: jobs } = await db
      .prepare(
        `SELECT j.id, j.number, j.service_suburb, j.appliance_type, cu.name AS customer_name, bi.part_status
         FROM job j JOIN contact cu ON cu.id = j.customer_id LEFT JOIN job_bigin bi ON bi.job_id = j.id WHERE j.status = 'Waiting for parts' AND j.business_id = :business ORDER BY j.number`,
      )
      .all<{ id: string; number: number; service_suburb: string; appliance_type: string; customer_name: string; part_status: string | null }>();

    const parts = await partsForJobs(db, jobs.map((j) => j.id));
    const rows = [];
    for (const j of jobs) {
      const { orders: all, needed } = parts.get(j.id)!;
      const orders = all.filter((o) => !o.wrong);
      const outstanding = orders
        .filter((o) => o.arrivedAt === null)
        .map((o) => ({
          id: o.id, supplier: o.supplier, partNumber: o.partNumber, description: o.description, quantity: o.quantity,
          expectedDate: o.expectedDate, overdue: o.expectedDate !== null && o.expectedDate < today,
        }));
      const dates = outstanding.map((o) => o.expectedDate).filter((d): d is string => d !== null).sort();
      rows.push({
        jobId: j.id,
        jobNumber: j.number,
        customerName: j.customer_name,
        suburb: j.service_suburb,
        applianceType: j.appliance_type,
        ordered: orders.length > 0 || j.part_status === "Ordered",
        /** Bigin says only that there are parts, not which. */
        fromBigin: j.part_status !== null,
        partsIn: allIn(orders),
        arrivedCount: orders.length - outstanding.length,
        earliestExpected: dates[0] ?? null,
        overdue: outstanding.some((o) => o.overdue),
        outstanding,
        needed,
      });
    }
    rows.sort(
      (a, b) =>
        Number(b.overdue) - Number(a.overdue) ||
        (a.earliestExpected ?? "9999").localeCompare(b.earliestExpected ?? "9999") ||
        a.jobNumber - b.jobNumber,
    );
    return c.json(rows);
  });

  return r;
}
