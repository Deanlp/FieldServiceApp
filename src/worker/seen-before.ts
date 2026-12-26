import { Hono } from "hono";
import { serialKey } from "../domain/serial-number";
import { withoutClient } from "../domain/without-client";
import type { AppContext } from "./app";
import { requireRole } from "./auth";
import type { BusinessDb } from "./business";
import { selectByIds } from "./by-ids";
import { MAY_OPEN } from "./sql";

/** Another Job for the appliance with the same serial number. */
export interface SeenBefore {
  number: number;
  status: string;
  /** Its last finished Visit, or the day it came in. */
  day: string;
  appliance: { type: string; brand: string | null; model: string | null };
  problem: string;
  reports: { day: string; notes: string }[];
  fitted: { partNumber: string; description: string; quantity: number }[];
  /** Only for the Office. */
  customerName?: string;
  mayOpen: boolean;
}

const AT_MOST = 10;

/** The newest other Jobs for one serial number (#55). For a Technician, whoever they were for is left out of everything (ADR 0027). */
async function seenBefore(db: BusinessDb, serial: unknown, besides: unknown, technician: string | null): Promise<SeenBefore[]> {
  const key = typeof serial === "string" ? serialKey(serial.slice(0, 200)) : null;
  if (!key) return [];
  const { results } = await db
    .prepare(
      `SELECT j.id, j.number, j.status, j.appliance_type, j.brand, j.model, j.reported_fault, j.service_line, j.service_suburb, bi.service_report,
         cu.name AS customer_name, cu.kind AS customer_kind, pa.name AS payer_name, pa.kind AS payer_kind,
         COALESCE((SELECT MAX(date) FROM visit WHERE job_id = j.id AND status = 'Done'), date(j.created_at / 1000, 'unixepoch', '+2 hours')) AS day,
         ${technician === null ? "1" : MAY_OPEN("j.id", "?3")} AS may_open
       FROM job j JOIN contact cu ON cu.id = j.customer_id JOIN contact pa ON pa.id = j.payer_id LEFT JOIN job_bigin bi ON bi.job_id = j.id
       WHERE j.business_id = :business AND j.serial_key = ?1 AND j.id IS NOT ?2 ORDER BY day DESC, j.number DESC LIMIT ${AT_MOST}`,
    )
    .bind(key, typeof besides === "string" ? besides : null, ...(technician === null ? [] : [technician]))
    .all<{
      id: string; number: number; status: string; appliance_type: string; brand: string | null; model: string | null; reported_fault: string; service_line: string; service_suburb: string; service_report: string | null;
      customer_name: string; customer_kind: string; payer_name: string; payer_kind: string; day: string; may_open: number;
    }>();
  const [visits, parts] = await selectByIds<[{ job_id: string; date: string; work_notes: string }[], { job_id: string; part_number: string; description: string; quantity: number }[]]>(
    db,
    results.map((j) => j.id),
    "SELECT job_id, date, work_notes FROM visit WHERE job_id IN (:ids) AND status = 'Done' AND work_notes IS NOT NULL AND work_notes != '' AND business_id = :business ORDER BY date DESC, position DESC",
    // The one part that a job from Bigin has says only that there are parts.
    "SELECT job_id, part_number, description, quantity FROM part WHERE job_id IN (:ids) AND status = 'Fitted' AND id NOT LIKE 'bigin-%' AND business_id = :business ORDER BY rowid",
  );
  return results.map((j) => {
    const about = {
      names: [{ name: j.customer_name, isPerson: j.customer_kind === "person" }, { name: j.payer_name, isPerson: j.payer_kind === "person" }],
      addresses: [{ line: j.service_line, suburb: j.service_suburb }],
    };
    const words = (text: string) => (technician === null ? text : withoutClient(text, about));
    const reports = visits.filter((v) => v.job_id === j.id).map((v) => ({ day: v.date, notes: words(v.work_notes) }));
    return {
      number: j.number,
      status: j.status,
      day: j.day,
      appliance: { type: j.appliance_type, brand: j.brand, model: j.model },
      problem: words(j.reported_fault),
      reports: reports.length === 0 && j.service_report ? [{ day: j.day, notes: words(j.service_report) }] : reports,
      fitted: parts.filter((p) => p.job_id === j.id).map((p) => ({ partNumber: p.part_number, description: p.description, quantity: p.quantity })),
      ...(technician === null && { customerName: j.customer_name }),
      mayOpen: j.may_open === 1,
    };
  });
}

const asked = async (c: { req: { json(): Promise<unknown> } }) => ((await c.req.json().catch(() => null)) ?? {}) as { serialNumber?: unknown; jobId?: unknown };

/** For the Office: what was done before for the serial number that a Job has, or that somebody is typing. It is a POST so that nothing typed is in an address. */
export function seenBeforeRoutes() {
  const r = new Hono<AppContext>();
  r.post("/seen-before", requireRole("office"), async (c) => {
    const b = await asked(c);
    return c.json(await seenBefore(c.var.db, b.serialNumber, b.jobId, null));
  });
  return r;
}

/** The same for a Job that somebody may open, with the serial number that it has or that they are typing on its report. */
export function mySeenBeforeRoutes() {
  const r = new Hono<AppContext>();
  r.post("/jobs/:id/seen-before", async (c) => {
    const { db, user } = c.var;
    const job = await db.prepare(`SELECT j.id FROM job j WHERE j.id = ?1 AND j.business_id = :business AND ${MAY_OPEN("j.id", "?2")}`).bind(c.req.param("id"), user.id).first<{ id: string }>();
    if (!job) return c.json({ error: "not_found" }, 404);
    return c.json(await seenBefore(db, (await asked(c)).serialNumber, job.id, user.id));
  });
  return r;
}
