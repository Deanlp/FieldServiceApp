import { Hono } from "hono";
import type { AppContext } from "./app";
import { requireRole } from "./auth";
import { recordJobNote, type Ctx } from "./jobs";
import { describeSlot, stampsFor, type Stamp } from "./visits";

const NEXT: Record<string, "On my way" | "On site" | "Done" | null> = { Scheduled: "On my way", "On my way": "On site", "On site": "Done", Done: null };
const PREVIOUS: Record<string, string> = { "On my way": "Scheduled", "On site": "On my way", Done: "On site" };
const UNDO_WINDOW_MS = 2 * 60_000;

class Invalid extends Error {}

function parseLocation(raw: unknown): { lat: number; lng: number; accuracy: number | null } | null {
  if (raw === undefined || raw === null) return null;
  const l = raw as { lat?: unknown; lng?: unknown; accuracyMeters?: unknown };
  if (typeof l.lat !== "number" || typeof l.lng !== "number" || !Number.isFinite(l.lat) || !Number.isFinite(l.lng) || Math.abs(l.lat) > 90 || Math.abs(l.lng) > 180) {
    throw new Invalid("invalid_location");
  }
  const acc = typeof l.accuracyMeters === "number" && Number.isFinite(l.accuracyMeters) && l.accuracyMeters >= 0 ? l.accuracyMeters : null;
  return { lat: l.lat, lng: l.lng, accuracy: acc };
}

async function ownVisit(db: D1Database, visitId: string, userId: string) {
  return db
    .prepare(
      `SELECT v.id, v.job_id, v.date, v.start_time, v.status, u.name AS technician_name
       FROM visit v JOIN app_user u ON u.id = v.technician_id WHERE v.id = ? AND v.technician_id = ?`,
    )
    .bind(visitId, userId)
    .first<{ id: string; job_id: string; date: string; start_time: string; status: string; technician_name: string }>();
}

async function statusState(db: D1Database, visitId: string, status: string, now: number) {
  const stamps: Stamp[] = (await stampsFor(db, [visitId])).get(visitId) ?? [];
  const last = stamps[stamps.length - 1];
  return { id: visitId, status, nextStatus: NEXT[status] ?? null, canUndo: !!last && now - last.at <= UNDO_WINDOW_MS, stamps };
}

/**
 * A Technician's own view: only Visits assigned to them, and only what is
 * needed on site. Payer, Partner, references, pricing and the Customer's
 * email are deliberately never selected here (POPIA: need-to-know).
 */
export function myRoutes() {
  const r = new Hono<AppContext>();
  r.use(requireRole("technician"));

  r.get("/visits", async (c) => {
    const date = c.req.query("date") ?? capeTownDate(c.var.deps.clock.now());
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return c.json({ error: "invalid_date" }, 400);
    const { results } = await c.env.DB.prepare(
      `SELECT v.id, v.date, v.start_time, v.duration_minutes, v.status,
              j.number, j.service_suburb, j.appliance_type, j.reported_fault, cu.name AS customer_name
       FROM visit v JOIN job j ON j.id = v.job_id JOIN contact cu ON cu.id = j.customer_id
       WHERE v.technician_id = ? AND v.date = ? ORDER BY v.start_time, v.created_at`,
    )
      .bind(c.var.user.id, date)
      .all<{ id: string; date: string; start_time: string; duration_minutes: number; status: string; number: number; service_suburb: string; appliance_type: string; reported_fault: string; customer_name: string }>();
    return c.json(
      results.map((v) => ({
        id: v.id,
        date: v.date,
        startTime: v.start_time,
        durationMinutes: v.duration_minutes,
        status: v.status,
        jobNumber: v.number,
        customerName: v.customer_name,
        suburb: v.service_suburb,
        applianceType: v.appliance_type,
        reportedFault: v.reported_fault,
      })),
    );
  });

  r.post("/visits/:id/status", async (c) => {
    const db = c.env.DB;
    const visit = await ownVisit(db, c.req.param("id"), c.var.user.id);
    if (!visit) return c.json({ error: "not_found" }, 404);
    const b = ((await c.req.json().catch(() => null)) ?? {}) as { to?: unknown; location?: unknown };
    let loc;
    try {
      loc = parseLocation(b.location);
    } catch (e) {
      if (e instanceof Invalid) return c.json({ error: e.message }, 400);
      throw e;
    }
    const to = typeof b.to === "string" ? b.to : "";
    if (NEXT[visit.status] !== to) return c.json({ error: "transition_not_allowed" }, 400);

    const now = c.var.deps.clock.now();
    await db.batch([
      db.prepare("UPDATE visit SET status = ? WHERE id = ?").bind(to, visit.id),
      db
        .prepare("INSERT INTO visit_stamp (id, visit_id, status, at, lat, lng, accuracy_meters) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .bind(crypto.randomUUID(), visit.id, to, now, loc?.lat ?? null, loc?.lng ?? null, loc?.accuracy ?? null),
    ]);
    const slot = `${describeSlot(visit.date, visit.start_time)} Visit`;
    const who = visit.technician_name;
    await recordJobNote(c as unknown as Ctx, visit.job_id, "visit", to === "On my way" ? `${who} is on the way (${slot})` : to === "On site" ? `${who} arrived on site (${slot})` : `${who} finished the Visit (${slot})`);
    return c.json(await statusState(db, visit.id, to, now));
  });

  r.post("/visits/:id/undo", async (c) => {
    const db = c.env.DB;
    const visit = await ownVisit(db, c.req.param("id"), c.var.user.id);
    if (!visit) return c.json({ error: "not_found" }, 404);
    const now = c.var.deps.clock.now();
    const last = ((await stampsFor(db, [visit.id])).get(visit.id) ?? []).at(-1);
    if (!last) return c.json({ error: "nothing_to_undo" }, 400);
    if (now - last.at > UNDO_WINDOW_MS) return c.json({ error: "undo_window_passed" }, 400);

    const back = PREVIOUS[visit.status] ?? "Scheduled";
    await db.batch([
      db.prepare("DELETE FROM visit_stamp WHERE visit_id = ? AND at = ? AND status = ?").bind(visit.id, last.at, last.status),
      db.prepare("UPDATE visit SET status = ? WHERE id = ?").bind(back, visit.id),
    ]);
    await recordJobNote(c as unknown as Ctx, visit.job_id, "visit", `${visit.technician_name} undid a tap: back to ${back} (${describeSlot(visit.date, visit.start_time)} Visit)`);
    return c.json(await statusState(db, visit.id, back, now));
  });

  r.get("/visits/:id", async (c) => {
    const db = c.env.DB;
    const v = await db
      .prepare(
        `SELECT v.id, v.job_id, v.date, v.start_time, v.duration_minutes, v.status,
                j.number, j.customer_id, j.service_line, j.service_suburb, j.appliance_type, j.brand, j.model,
                j.serial_number, j.purchase_date, j.reported_fault, j.fault_category, cu.name AS customer_name
         FROM visit v JOIN job j ON j.id = v.job_id JOIN contact cu ON cu.id = j.customer_id
         WHERE v.id = ? AND v.technician_id = ?`,
      )
      .bind(c.req.param("id"), c.var.user.id)
      .first<Record<string, any>>();
    if (!v) return c.json({ error: "not_found" }, 404);

    const [phones, past] = await db.batch([
      db.prepare("SELECT e164 FROM contact_phone WHERE contact_id = ? ORDER BY position").bind(v.customer_id),
      db
        .prepare(
          `SELECT pv.id, pv.date, pv.start_time, pv.status, u.name AS technician_name
           FROM visit pv JOIN app_user u ON u.id = pv.technician_id
           WHERE pv.job_id = ? AND pv.id != ? ORDER BY pv.date, pv.start_time`,
        )
        .bind(v.job_id, v.id),
    ]);

    const state = await statusState(db, v.id, v.status, c.var.deps.clock.now());
    return c.json({
      id: v.id,
      date: v.date,
      startTime: v.start_time,
      durationMinutes: v.duration_minutes,
      status: v.status,
      nextStatus: state.nextStatus,
      canUndo: state.canUndo,
      jobNumber: v.number,
      customer: { name: v.customer_name, phones: (phones!.results as { e164: string }[]).map((p) => p.e164) },
      address: { line: v.service_line, suburb: v.service_suburb },
      appliance: { type: v.appliance_type, brand: v.brand, model: v.model, serialNumber: v.serial_number, purchaseDate: v.purchase_date },
      reportedFault: v.reported_fault,
      faultCategory: v.fault_category,
      pastVisits: (past!.results as { id: string; date: string; start_time: string; status: string; technician_name: string }[]).map((p) => ({
        id: p.id,
        date: p.date,
        startTime: p.start_time,
        status: p.status,
        technicianName: p.technician_name,
      })),
    });
  });

  return r;
}

/** Today's date in Cape Town (UTC+2, no daylight saving). */
export function capeTownDate(nowMs: number): string {
  return new Date(nowMs + 2 * 3_600_000).toISOString().slice(0, 10);
}
