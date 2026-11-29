import { Hono } from "hono";
import type { AppContext } from "./app";
import { requireRole } from "./auth";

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

    return c.json({
      id: v.id,
      date: v.date,
      startTime: v.start_time,
      durationMinutes: v.duration_minutes,
      status: v.status,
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
