import { Hono } from "hono";
import { technicianWords } from "../domain/bigin-job";
import { jobRef } from "../domain/job-number";
import type { AppContext } from "./app";
import { requireRole } from "./auth";
import { capeTownDate } from "./my";
import { excelFile, type Column } from "../domain/xlsx";

const COLUMNS: Column[] = [
  { title: "Ticket number", width: 18 },
  { title: "AR number", width: 12 },
  { title: "Name", width: 26 },
  { title: "Appliance", width: 34 },
  { title: "Serial number", width: 22 },
  { title: "Visit date", width: 12 },
  { title: "Report", width: 90 },
];

/** The list for the monthly claim, at /jobs/claim.xlsx: every Job in To submit to SMEG, oldest first, with its last Visit. */
export function claimRoutes() {
  const r = new Hono<AppContext>();
  r.use("/claim.xlsx", requireRole("office"));
  r.get("/claim.xlsx", async (c) => {
    const { results } = await c.var.db
      .prepare(
        `SELECT j.number, j.partner_reference, cu.name, j.appliance_type, j.brand, j.model, j.serial_number, v.date, v.work_notes, bi.service_report,
           EXISTS (SELECT 1 FROM visit_bigin WHERE visit_id = v.id) AS copied
         FROM job j JOIN contact cu ON cu.id = j.customer_id LEFT JOIN job_bigin bi ON bi.job_id = j.id
         LEFT JOIN visit v ON v.id = (SELECT id FROM visit WHERE job_id = j.id AND status = 'Done' ORDER BY date DESC, position DESC LIMIT 1)
         WHERE j.status = 'To submit to SMEG' AND j.business_id = :business ORDER BY j.number`,
      )
      .all<{
        number: number; partner_reference: string | null; name: string; appliance_type: string; brand: string | null; model: string | null; serial_number: string | null;
        date: string | null; work_notes: string | null; service_report: string | null; copied: number;
      }>();
    const rows = results.map((j) => [
      j.partner_reference,
      jobRef(j.number),
      j.name,
      [j.brand !== "Other" && j.brand, j.appliance_type, j.model].filter(Boolean).join(" "),
      j.serial_number,
      j.date && { day: j.date },
      (j.work_notes && (j.copied === 1 ? technicianWords(j.work_notes) : j.work_notes)) || j.service_report,
    ]);
    return new Response(excelFile("SMEG claim", COLUMNS, rows), {
      headers: {
        "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "content-disposition": `attachment; filename="smeg-claim-${capeTownDate(c.var.deps.clock.now())}.xlsx"`,
      },
    });
  });
  return r;
}
