import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { CLOSING_REASONS, JOB_STATUSES } from "../../src/domain/job-lifecycle";

/** Migration 0017 moves every old status to one of the seven. This runs it over a Job in each of the old ten. */

const db = env.OLD_DB;
const B = "happy-appliances";
const LAST_MOVE = Date.parse("2026-11-02T22:30:00Z"); // half past midnight on 3 November in Cape Town

type Old = { status: string; outcome?: string; warranty?: 1; partner?: 1; visit?: "Scheduled" | "Done"; needed?: 1; ordered?: "waiting" | "arrived" };
const JOBS: [Old, now: { status: string; reason?: string; fee?: 1 }][] = [
  [{ status: "New" }, { status: "To book", fee: 1 }],
  [{ status: "New", warranty: 1 }, { status: "To book" }],
  [{ status: "New", partner: 1 }, { status: "To book" }],
  [{ status: "Scheduled", visit: "Scheduled" }, { status: "In progress" }],
  [{ status: "Scheduled", visit: "Done" }, { status: "To check" }],
  [{ status: "Scheduled" }, { status: "To book" }],
  [{ status: "Awaiting quote approval" }, { status: "Waiting for approval" }],
  [{ status: "Awaiting parts" }, { status: "Waiting for parts" }],
  [{ status: "Awaiting parts", ordered: "waiting" }, { status: "Waiting for parts" }],
  [{ status: "Awaiting parts", ordered: "arrived" }, { status: "To book" }],
  [{ status: "Awaiting parts", ordered: "arrived", visit: "Done", needed: 1 }, { status: "Waiting for parts" }],
  [{ status: "Ready to invoice" }, { status: "To check" }],
  [{ status: "Ready to claim", warranty: 1 }, { status: "To submit to SMEG" }],
  [{ status: "Invoiced" }, { status: "Closed", reason: "Repaired" }],
  [{ status: "Claimed", warranty: 1 }, { status: "Closed", reason: "Repaired" }],
  [{ status: "Closed", outcome: "Repaired" }, { status: "Closed", reason: "Repaired" }],
  [{ status: "Closed", outcome: "Beyond economic repair" }, { status: "Closed", reason: "Can't be repaired" }],
  [{ status: "Closed", outcome: "Quote declined" }, { status: "Closed", reason: "Client declined" }],
  [{ status: "Cancelled", outcome: "Cancelled" }, { status: "Closed", reason: "Cancelled" }],
];

const rows = async (table: string) => (await db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all<Record<string, unknown>>()).results;

it("gives every old status its new one, and leaves everything else as it was", async () => {
  const all = env.TEST_MIGRATIONS;
  const at = all.findIndex((m) => m.name.startsWith("0017"));
  await applyD1Migrations(db, all.slice(0, at));
  await db.batch([
    db.prepare(`INSERT INTO app_user (id, business_id, name, email, role, is_owner, created_at) VALUES ('u', '${B}', 'Tech', 'tech@example.co.za', 'technician', 0, 1)`),
    db.prepare(`INSERT INTO contact (id, business_id, kind, name, created_at, updated_at) VALUES ('p', '${B}', 'person', 'Nandi Example', 1, 1)`),
    ...JOBS.flatMap(([j], i) => {
      const id = `j${i}`;
      return [
        db
          .prepare(
            `INSERT INTO job (id, business_id, number, status, customer_id, payer_id, partner_id, service_line, service_suburb, lead_channel, warranty, appliance_type, reported_fault, created_at, created_by, outcome)
             VALUES (?, '${B}', ?, ?, 'p', 'p', ?, '14 Kettle Lane', 'Milkwood', 'Repeat', ?, 'Oven', 'Not heating', 1, 'u', ?)`,
          )
          .bind(id, i, j.status, j.partner ? "p" : null, j.warranty ?? 0, j.outcome ?? null),
        db.prepare("INSERT INTO job_event (id, job_id, at, by_user, from_status, to_status, kind) VALUES (?, ?, ?, 'u', 'New', ?, 'status')").bind(`e${i}`, id, LAST_MOVE, j.status),
        db.prepare("INSERT INTO job_event (id, job_id, at, by_user, from_status, to_status, kind) VALUES (?, ?, ?, 'u', ?, ?, 'address')").bind(`n${i}`, id, LAST_MOVE + 9e9, j.status, j.status),
        ...(j.visit ? [db.prepare(`INSERT INTO visit (id, business_id, job_id, technician_id, date, start_time, duration_minutes, status, created_at, created_by) VALUES (?, '${B}', ?, 'u', '2026-11-02', '08:00', 60, ?, 1, 'u')`).bind(`v${i}`, id, j.visit)] : []),
        ...(j.needed ? [db.prepare(`INSERT INTO visit_part (id, business_id, visit_id, kind, position, part_number, description, quantity) VALUES (?, '${B}', ?, 'needed', 0, '000111', 'Seal', 1)`).bind(`n${i}`, `v${i}`)] : []),
        ...(j.ordered ? [db.prepare(`INSERT INTO part_order (id, business_id, job_id, supplier, part_number, description, quantity, order_date, arrived_at, created_at, created_by) VALUES (?, '${B}', ?, 'X', '000111', 'Seal', 1, '2026-11-02', ?, 1, 'u')`).bind(`o${i}`, id, j.ordered === "arrived" ? 5 : null)] : []),
      ];
    }),
  ]);
  const others = ["contact", "app_user", "job_event", "visit", "visit_part", "part_order"];
  const before = { job: await rows("job"), others: await Promise.all(others.map(rows)) };

  await applyD1Migrations(db, all.slice(0, at + 1));

  const jobs = await rows("job");
  expect(jobs).toEqual(
    JOBS.map(([, now], i) => ({
      ...before.job[i],
      status: now.status,
      outcome: now.reason ?? null,
      fee_before_visit: now.fee ?? 0,
      fee_paid_at: null,
      in_workshop: 0,
      closed_on: now.status === "Closed" ? "2026-11-03" : null,
    })),
  );
  for (const j of jobs) {
    expect(JOB_STATUSES).toContain(j.status);
    if (j.status === "Closed") expect(CLOSING_REASONS).toContain(j.outcome);
  }
  expect(await Promise.all(others.map(rows))).toEqual(before.others);
  expect((await db.prepare("PRAGMA foreign_key_check").all()).results).toEqual([]);
});
