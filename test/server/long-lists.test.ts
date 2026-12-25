import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { businessDb, FIRST_BUSINESS } from "../../src/worker/business";
import { selectByIds } from "../../src/worker/by-ids";
import { loadContacts } from "../../src/worker/contacts";
import { itemsById } from "../../src/worker/ledger";
import type { Features } from "../../src/domain/features";
import { harness } from "../support/auth";

const N = 250; // more than D1's 100 bound values in one query
const db = businessDb(env.DB, FIRST_BUSINESS);
const nr = (i: number) => String(i).padStart(3, "0");
const each = (make: (i: number) => D1PreparedStatement) => env.DB.batch(Array.from({ length: N }, (_, i) => make(i)));

async function setup(features: Partial<Features> = {}) {
  const h = harness(features);
  const cookie = await h.setupOwner();
  const owner = (await h.call("GET", "/api/me", undefined, cookie)).body.id as string;
  const get = (path: string) => h.call("GET", path, undefined, cookie);
  await each((i) => env.DB.prepare("INSERT INTO contact (id, business_id, kind, name, created_at, updated_at) VALUES (?, 'happy-appliances', 'organisation', ?, 0, 0)").bind(`c${nr(i)}`, `Made-up ${nr(i)}`));
  await each((i) => env.DB.prepare("INSERT INTO contact_phone (contact_id, position, e164, national) VALUES (?, 0, ?, ?)").bind(`c${nr(i)}`, `+27215550${nr(i)}`, `0215550${nr(i)}`));
  const job = (i: number, status = "Waiting for parts") =>
    env.DB.prepare(
      `INSERT INTO job (id, business_id, number, status, customer_id, payer_id, service_line, service_suburb, lead_channel, warranty, appliance_type, reported_fault, created_at, created_by)
       VALUES (?, 'happy-appliances', ?, ?, ?, ?, '14 Kettle Lane', 'Milkwood', 'Other', 1, 'Oven', 'Not heating', 0, ?)`,
    ).bind(`j${nr(i)}`, 2000 + i, status, `c${nr(i)}`, `c${nr(i)}`, owner);
  await env.DB.prepare("INSERT INTO app_user (id, business_id, name, email, role, created_at) VALUES ('t1', 'happy-appliances', 'Tech', 'tech@example.co.za', 'technician', 0)").run();
  const visit = (i: number, jobId: string) =>
    env.DB.prepare(
      "INSERT INTO visit (id, business_id, job_id, technician_id, date, start_time, duration_minutes, status, work_notes, created_at, created_by) VALUES (?, 'happy-appliances', ?, 't1', '2026-11-02', ?, 60, 'Done', ?, 0, ?)",
    ).bind(`v${nr(i)}`, jobId, `${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}`, `Note ${nr(i)}`, owner);
  const order = (i: number, jobId: string) =>
    env.DB.prepare(
      "INSERT INTO part_order (id, business_id, job_id, supplier, part_number, description, quantity, order_date, created_at, created_by) VALUES (?, 'happy-appliances', ?, 'Supplier', ?, 'Part', 1, '2026-11-01', ?, ?)",
    ).bind(`p${nr(i)}`, jobId, `P-${nr(i)}`, i, owner);
  return { get, job, visit, order };
}

describe(`lists of ${N}`, () => {
  it("contacts, each with its own phone number, in order", async () => {
    await setup();
    const contacts = await loadContacts(db, Array.from({ length: N }, (_, i) => `c${nr(i)}`));
    expect(contacts.map((c) => [c.name, c.phones[0]])).toEqual(Array.from({ length: N }, (_, i) => [`Made-up ${nr(i)}`, `+27215550${nr(i)}`]));
  });

  it("visits on one job, each with its own note", async () => {
    const { get, job, visit } = await setup();
    await job(0).run();
    await each((i) => visit(i, "j000"));
    await each((i) => env.DB.prepare("INSERT INTO visit_stamp (id, visit_id, status, at) VALUES (?, ?, 'Done', ?)").bind(`s${nr(i)}`, `v${nr(i)}`, i));
    const res = await get("/api/jobs/j000/visits");
    expect(res.status).toBe(200);
    expect(res.body.map((v: any) => [v.id, v.closeOut.workNotes, v.stamps[0].at])).toEqual(Array.from({ length: N }, (_, i) => [`v${nr(i)}`, `Note ${nr(i)}`, i]));
  });

  it("parts on one job, and jobs that wait for parts", async () => {
    const { get, job, order } = await setup();
    await each((i) => job(i));
    await each((i) => order(i, "j000"));
    const one = await get("/api/jobs/j000/parts-orders");
    expect(one.body.orders.map((o: any) => o.partNumber)).toEqual(Array.from({ length: N }, (_, i) => `P-${nr(i)}`));
    const waiting = await get("/api/parts/awaiting");
    expect(waiting.status).toBe(200);
    expect(waiting.body).toHaveLength(N);
    expect(waiting.body.filter((r: any) => r.ordered).map((r: any) => [r.jobId, r.outstanding.length])).toEqual([["j000", N]]);
  });

  it("warranty jobs, each with its own visit", async () => {
    const { get, job, visit } = await setup({ warranty: true });
    await each((i) => job(i, "To submit to SMEG"));
    await each((i) => visit(i, `j${nr(i)}`));
    const res = await get("/api/warranty");
    expect(res.status).toBe(200);
    expect(res.body.checkBeforeAdding).toHaveLength(N);
    expect(res.body.checkBeforeAdding.every((s: any) => s.interventionDate === "2026-11-02")).toBe(true);
  });

  it("item prices", async () => {
    await each((i) => env.DB.prepare("INSERT INTO ledger_item (business_id, item_id, name, rate, synced_at) VALUES ('happy-appliances', ?, ?, ?, 0)").bind(`i${nr(i)}`, `Item ${nr(i)}`, i));
    const prices = await itemsById(db, Array.from({ length: N }, (_, i) => `i${nr(i)}`));
    expect(prices.size).toBe(N);
    expect(prices.get("i249")).toEqual({ rate: 249 });
  });
});

describe("selectByIds", () => {
  it("returns nothing for no ids, and each row once when an id is repeated across groups", async () => {
    const { job } = await setup();
    await job(0).run();
    const sql = "SELECT id FROM job WHERE id IN (:ids) AND business_id = :business";
    expect(await selectByIds<[{ id: string }[]]>(db, [], sql)).toEqual([[]]);
    const ids = ["j000", ...Array.from({ length: 150 }, (_, i) => `none${i}`), "j000"];
    expect(await selectByIds<[{ id: string }[]]>(db, ids, sql)).toEqual([[{ id: "j000" }]]);
  });
});
