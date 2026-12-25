import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { harness } from "../support/auth";

const DAY = "2026-11-02";
type Role = "owner" | "office" | "technician";
const mail = (role: Role) => `${role}@example.co.za`;

/** One person in each role. The owner is the one from the first login. */
async function setup() {
  const h = harness();
  const cookies = { owner: await h.setupOwner() } as Record<Role, string>;
  const call = (method: string, path: string, body?: unknown, cookie = cookies.owner) => h.call(method, `/api${path}`, body, cookie);
  const ids = { owner: (await call("GET", "/me")).body.id } as Record<Role, string>;
  const add = async (role: Role, email = mail(role)) => (await call("POST", "/users", { name: `Made-up ${role}`, email, role })).body.id as string;
  for (const role of ["office", "technician"] as const) {
    ids[role] = await add(role);
    cookies[role] = await h.signIn(mail(role));
  }
  const status = async (cookie: string) => (await call("GET", "/me", undefined, cookie)).status;
  const user = async (id: string) => (await call("GET", "/users")).body.find((u: { id: string }) => u.id === id);
  return { h, call, cookies, ids, add, status, user };
}

describe("what each role may do", () => {
  it("holds on the server for all three", async () => {
    const { call, cookies, ids } = await setup();
    const customer = (await call("POST", "/contacts", { kind: "person", name: "Nandi Example", phones: ["082 123 4567"] })).body.contact;
    const newJob = async () => (await call("POST", "/jobs", { customerId: customer.id, serviceAddress: { line: "14 Kettle Lane", suburb: "Milkwood" }, warranty: false, feeBeforeVisit: false, appliance: { type: "Oven" }, reportedFault: "Not heating" })).body;
    const [job, other] = [await newJob(), await newJob()];
    const book = async (jobId: string, technicianId: string, date = DAY) => (await call("POST", `/jobs/${jobId}/visits`, { technicianId, date, startTime: "08:00" })).body.visit;
    const visit = await book(job.id, ids.technician);
    const second = (await call("POST", "/users", { name: "Second", email: "second@example.co.za", role: "technician" })).body;
    const theirs = await book(other.id, second.id);

    const all = [200, 200, 200], officeUp = [403, 200, 200], ownerOnly = [403, 403, 200];
    const table: [row: string, path: string, technician_office_owner: number[]][] = [
      ["own visits", `/my/visits?date=${DAY}`, all],
      ["own visits, with the job's history", `/my/visits/${visit.id}`, [200, 404, 404]],
      ["somebody else's visit", `/my/visits/${theirs.id}`, [404, 404, 404]],
      ["all jobs", "/jobs", officeUp],
      ["any job", `/jobs/${other.id}`, officeUp],
      ["contacts", "/contacts?q=nandi", officeUp],
      ["one contact", `/contacts/${customer.id}`, officeUp],
      ["planner", `/schedule?from=${DAY}&to=${DAY}`, officeUp],
      ["parts", "/parts/awaiting", officeUp],
      ["partners to choose from", "/partners", officeUp],
      ["users", "/users", ownerOnly],
      ["partners, fees and message wording", "/settings", ownerOnly],
    ];
    for (const [row, path, expected] of table) {
      const got = [];
      for (const role of ["technician", "office", "owner"] as const) got.push((await call("GET", path, undefined, cookies[role])).status);
      expect([row, got]).toEqual([row, expected]);
    }
    expect((await call("GET", `/my/visits?date=${DAY}`, undefined, cookies.technician)).body).toHaveLength(1);
  });

  it("only an owner changes a user or a setting", async () => {
    const { call, cookies, ids } = await setup();
    const before = (await call("GET", "/users")).body;
    for (const cookie of [cookies.office, cookies.technician])
      for (const [method, path, body] of [
        ["POST", "/users", { name: "X", email: "x@example.co.za", role: "owner" }],
        ["PATCH", `/users/${ids.office}`, { role: "owner" }],
        ["PATCH", `/users/${ids.technician}`, { role: "office" }],
        ["POST", `/users/${ids.owner}/sign-out`, undefined],
        ["PATCH", "/settings", { fee: "1" }],
      ] as const)
        expect([path, (await call(method, path, body, cookie)).status]).toEqual([path, 403]);
    expect((await call("GET", "/users")).body).toEqual(before);
  });
});

describe("the list of users", () => {
  it("shows how to reach each person, their role and when they last signed in", async () => {
    const { h, call, add, user } = await setup();
    const id = await add("technician", "new@example.co.za");
    await call("PATCH", `/users/${id}`, { phone: "082 123 4567" });
    expect(await user(id)).toEqual({ id, name: "Made-up technician", email: "new@example.co.za", phone: "+27821234567", role: "technician", isOwner: false, active: true, lastSignInAt: null });

    h.deps.clock.advanceMinutes(5);
    await h.signIn("new@example.co.za");
    expect((await user(id)).lastSignInAt).toBe(h.deps.clock.now());
  });

  it.each([
    ["no name", { name: " " }, "name_required"],
    ["a wrong email", { email: "someone" }, "invalid_email"],
    ["a wrong phone", { phone: "12345" }, "invalid_phone"],
    ["no role", { role: undefined }, "role_required"],
    ["an unknown role", { role: "constructor" }, "role_required"],
  ])("refuses a new user with %s", async (_case, wrong, error) => {
    const { call } = await setup();
    expect(await call("POST", "/users", { name: "X", email: "x@example.co.za", role: "office", ...wrong })).toMatchObject({ status: 400, body: { error } });
  });
});

describe("changing a user", () => {
  it("changes only what is sent, and keeps them signed in", async () => {
    const { call, ids, cookies, status, user } = await setup();
    const before = await user(ids.technician);
    await call("PATCH", `/users/${ids.technician}`, { name: "New Name", phone: "021 555 0199" });
    expect(await user(ids.technician)).toEqual({ ...before, name: "New Name", phone: "+27215550199" });
    await call("PATCH", `/users/${ids.technician}`, { phone: "" });
    expect((await user(ids.technician)).phone).toBeNull();
    expect(await status(cookies.technician)).toBe(200);
  });

  it("a new role or email address signs them out", async () => {
    const { h, call, ids, cookies, status } = await setup();
    await call("PATCH", `/users/${ids.technician}`, { role: "office" });
    expect(await status(cookies.technician)).toBe(401);
    expect((await call("GET", "/jobs", undefined, await h.signIn(mail("technician")))).status).toBe(200);

    await call("PATCH", `/users/${ids.office}`, { email: "New@example.co.za" });
    expect(await status(cookies.office)).toBe(401);
    const sent = h.deps.calls.sentEmails.length;
    await call("POST", "/auth/request-code", { email: mail("office") });
    expect(h.deps.calls.sentEmails.length).toBe(sent);
    expect(await status(await h.signIn("new@example.co.za"))).toBe(200);
  });

  it("a code that was sent before the change doesn't work after it", async () => {
    const { h, call, ids } = await setup();
    await call("POST", "/auth/request-code", { email: mail("office") });
    const code = h.lastCodeSentTo(mail("office"));
    await call("PATCH", `/users/${ids.office}`, { role: "technician" });
    expect((await call("POST", "/auth/verify", { email: mail("office"), code })).status).toBe(401);
  });

  it("an email address belongs to one person", async () => {
    const { call, ids } = await setup();
    expect((await call("PATCH", `/users/${ids.office}`, { email: "Technician@example.co.za" })).body).toEqual({ error: "email_taken" });
    expect((await call("PATCH", `/users/${ids.office}`, { email: mail("office") })).status).toBe(200);
    expect((await call("PATCH", "/users/missing", { name: "X" })).status).toBe(404);
  });
});

describe("a lost phone", () => {
  it("is signed out on the next request, with the login still on", async () => {
    const { h, call, ids, cookies, status, user } = await setup();
    const laptop = await h.signIn(mail("technician"));
    await call("POST", "/auth/request-code", { email: mail("technician") });
    const code = h.lastCodeSentTo(mail("technician"));

    expect((await call("POST", `/users/${ids.technician}/sign-out`)).status).toBe(200);

    expect([await status(cookies.technician), await status(laptop)]).toEqual([401, 401]);
    expect((await call("POST", "/auth/verify", { email: mail("technician"), code })).status).toBe(401);
    expect(await status(cookies.office)).toBe(200);
    expect((await user(ids.technician)).active).toBe(true);
    expect(await status(await h.signIn(mail("technician")))).toBe(200);
  });
});

describe("switching a login off", () => {
  it("ends it straight away, keeps the name on old visits, and can be undone", async () => {
    const { h, call, ids, cookies, status } = await setup();
    const customer = (await call("POST", "/contacts", { kind: "person", name: "Nandi Example", phones: ["082 123 4567"] })).body.contact;
    const job = (await call("POST", "/jobs", { customerId: customer.id, serviceAddress: { line: "14 Kettle Lane", suburb: "Milkwood" }, warranty: false, feeBeforeVisit: false, appliance: { type: "Oven" }, reportedFault: "Not heating" })).body;
    await call("POST", `/jobs/${job.id}/visits`, { technicianId: ids.technician, date: DAY, startTime: "08:00" });

    expect((await call("PATCH", `/users/${ids.technician}`, { active: false })).body).toMatchObject({ active: false });

    expect(await status(cookies.technician)).toBe(401);
    const sent = h.deps.calls.sentEmails.length;
    await call("POST", "/auth/request-code", { email: mail("technician") });
    expect(h.deps.calls.sentEmails.length).toBe(sent);
    expect((await call("GET", `/jobs/${job.id}/visits`)).body[0].technician.name).toBe("Made-up technician");
    expect((await call("GET", "/technicians")).body).toEqual([]); // can't be booked
    const board = async (day: string) => (await call("GET", `/schedule?from=${day}&to=${day}`)).body.technicians.map((t: { name: string }) => t.name);
    expect(await board(DAY)).toEqual(["Made-up technician"]); // the planned visit doesn't drop off the board
    expect(await board("2026-11-03")).toEqual([]);

    await call("PATCH", `/users/${ids.technician}`, { active: true });
    expect(await status(cookies.technician)).toBe(401); // the old phone stays out
    expect(await status(await h.signIn(mail("technician")))).toBe(200);
  });
});

describe("the owners", () => {
  it("can be more than one, and nobody takes away their own role or login", async () => {
    const { h, call, ids, status, cookies } = await setup();
    for (const change of [{ active: false }, { role: "office" }, { role: "technician" }]) expect((await call("PATCH", `/users/${ids.owner}`, change)).body).toEqual({ error: "cannot_change_self" });

    await call("PATCH", `/users/${ids.office}`, { role: "owner" });
    const second = await h.signIn(mail("office"));
    expect((await call("GET", "/users", undefined, second)).status).toBe(200);
    expect((await call("PATCH", `/users/${ids.owner}`, { role: "office" }, second)).body).toMatchObject({ role: "office", isOwner: false });
    expect(await status(cookies.owner)).toBe(401);
    expect((await call("PATCH", `/users/${ids.office}`, { active: false }, second)).body).toEqual({ error: "cannot_change_self" });
    expect((await call("GET", "/users", undefined, second)).body.filter((u: { isOwner: boolean }) => u.isOwner)).toHaveLength(1);
  });

  it("there is always one left, even when two remove each other at the same moment", async () => {
    const { h, call, ids, cookies } = await setup();
    await call("PATCH", `/users/${ids.office}`, { role: "owner" });
    const second = await h.signIn(mail("office"));

    await Promise.all([call("PATCH", `/users/${ids.office}`, { active: false }, cookies.owner), call("PATCH", `/users/${ids.owner}`, { role: "office" }, second)]);

    const { results } = await env.DB.prepare("SELECT id FROM app_user WHERE is_owner = 1 AND active = 1").all();
    expect(results).toHaveLength(1);
  });

  it("stay signed in when they correct their own email address", async () => {
    const { h, call, ids, cookies, status } = await setup();
    await call("PATCH", `/users/${ids.owner}`, { email: "boss@example.co.za" });
    expect(await status(cookies.owner)).toBe(200);
    expect(await status(await h.signIn("boss@example.co.za"))).toBe(200);
  });
});

it("nothing the server answers is kept on the device", async () => {
  const { h, cookies } = await setup();
  for (const [path, cookie] of [["/api/contacts?q=made", cookies.office], ["/api/me", undefined], ["/api/jobs/missing", cookies.office]] as const)
    expect((await h.callRaw("GET", path, undefined, {}, cookie)).headers.get("cache-control")).toBe("no-store");
});

it("migration 0019 keeps every user, and fills in the last sign-in from their sessions", async () => {
  const db = env.OLD_DB;
  const all = env.TEST_MIGRATIONS;
  const at = all.findIndex((m) => m.name.startsWith("0019"));
  await applyD1Migrations(db, all.slice(0, at));
  await db.batch([
    db.prepare("INSERT INTO app_user (id, business_id, name, email, role, is_owner, active, created_at) VALUES ('a', 'happy-appliances', 'A', 'a@example.co.za', 'office', 1, 1, 1), ('b', 'happy-appliances', 'B', 'b@example.co.za', 'technician', 0, 0, 2)"),
    db.prepare("INSERT INTO user_session (token_hash, user_id, created_at, expires_at) VALUES ('t1', 'a', 5, 9), ('t2', 'a', 7, 9)"),
  ]);
  const users = async () => (await db.prepare("SELECT * FROM app_user ORDER BY id").all()).results;
  const before = await users();
  await applyD1Migrations(db, all.slice(0, at + 1));
  expect(await users()).toEqual([{ ...before[0], phone: null, last_sign_in_at: 7 }, { ...before[1], phone: null, last_sign_in_at: null }]);
});
