import { Hono } from "hono";
import type { AppContext } from "./app";
import { requireRole } from "./auth";

/** Positions older than this are not "live": they are deleted rather than shown (a phone that went flat). */
export const POSITION_MAX_AGE_MS = 6 * 3_600_000;

/** Office view of every Technician currently on the way, with their latest position. */
export function liveRoutes() {
  const r = new Hono<AppContext>();
  r.use(requireRole("office"));

  r.get("/live", async (c) => {
    const db = c.var.db;
    const now = c.var.deps.clock.now();
    await db.prepare("DELETE FROM visit_position WHERE at < ? AND visit_id IN (SELECT id FROM visit WHERE business_id = :business)").bind(now - POSITION_MAX_AGE_MS).run();

    const { results } = await db
      .prepare(
        `SELECT v.id AS visit_id, v.job_id, v.technician_id, u.name AS technician_name, j.number, j.service_line, j.service_suburb, cu.name AS customer_name,
                (SELECT MAX(s.at) FROM visit_stamp s WHERE s.visit_id = v.id AND s.status = 'On my way') AS started_at,
                p.lat, p.lng, p.accuracy_meters, p.at AS position_at
         FROM visit v
         JOIN app_user u ON u.id = v.technician_id
         JOIN job j ON j.id = v.job_id
         JOIN contact cu ON cu.id = j.customer_id
         LEFT JOIN visit_position p ON p.visit_id = v.id
         WHERE v.status = 'On my way' AND v.business_id = :business
         ORDER BY started_at, j.number`,
      )
      .all<{
        visit_id: string; job_id: string; technician_id: string; technician_name: string; number: number; service_line: string; service_suburb: string;
        customer_name: string; started_at: number | null; lat: number | null; lng: number | null; accuracy_meters: number | null; position_at: number | null;
      }>();

    return c.json(
      results.map((v) => ({
        visitId: v.visit_id,
        jobId: v.job_id,
        jobNumber: v.number,
        technician: { id: v.technician_id, name: v.technician_name },
        customerName: v.customer_name,
        destination: { line: v.service_line, suburb: v.service_suburb },
        startedAt: v.started_at,
        position: v.lat === null || v.lng === null || v.position_at === null ? null : { lat: v.lat, lng: v.lng, accuracyMeters: v.accuracy_meters, at: v.position_at },
      })),
    );
  });

  return r;
}
