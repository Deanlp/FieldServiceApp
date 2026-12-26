import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Features } from "../../src/domain/features";
import { harness } from "../support/auth";

/** Who may use which route (the table in #36, checked for every route in #44). */
const ON: Features = { warranty: true, travelKm: true, stats: true, itemSearch: true, contactPush: true, biginCopy: true, biginBackup: true, biginSwitch: true, booksLinks: true, jobReader: true, oldRecords: true };

/** Without signing in. Nothing here says anything about a client. */
const OPEN = ["GET /health", "GET /setup", "POST /setup", "POST /auth/request-code", "POST /auth/verify", "POST /auth/sign-out"];

/** For everybody who is signed in. Each only gives what is theirs: see technician-day, photos, todos and messages.test.ts. */
const SIGNED_IN = [
  "GET /me", "GET /items", "GET /photos/:id",
  "GET /my/visits", "GET /my/visits/:id", "GET /my/jobs", "GET /my/jobs/:id", "POST /my/jobs/:id/seen-before",
  "POST /my/visits/:id/close-out",
  "PUT /my/jobs/:id/photos/:photo", "DELETE /my/jobs/:id/photos/:photo", "GET /my/todos", "POST /my/todos", "PATCH /my/todos/:id", "GET /my/visits/:id/messages/new", "POST /my/visits/:id/messages",
];

const OWNER = [
  "POST /contacts/:id/merge", "GET /users", "POST /users", "PATCH /users/:id", "POST /users/:id/sign-out",
  "GET /settings", "GET /test-records", "POST /test-records/clear", "PATCH /settings", "PUT /settings/messages/:key", "POST /settings/partners", "PATCH /settings/partners/:id",
  "GET /bigin-copy", "POST /bigin-copy/:action{check|step|start|stop}",
  "GET /bigin-backup", "POST /bigin-backup/:action{count|step|start|stop|retry}", "GET /bigin-backup/lists/:name", "GET /switch", "POST /switch/:action{leave-out|go|back|in-bigin}",
  "GET /books-links", "POST /books-links/page", "PUT /books-links/list.xlsx", "GET /books-links/list.xlsx",
  "GET /old-records", "GET /old-records/list", "PUT /old-records/years", "POST /old-records/:action{list|leave-out|approve|step}", "GET /contacts/:id/everything", "DELETE /contacts/:id/everything",
];

const routesOf = (h: ReturnType<typeof harness>) =>
  [...new Set(h.app.routes.filter((r) => r.method !== "ALL").map((r) => `${r.method} ${r.path.replace("/api", "")}`))].sort();
const isOfficeRoute = (route: string) => ![...OPEN, ...SIGNED_IN, ...OWNER].includes(route);

async function setup() {
  const h = harness(ON);
  const owner = await h.setupOwner();
  for (const role of ["office", "technician"]) await h.call("POST", "/api/users", { name: `Made-up ${role}`, email: `${role}@example.co.za`, role }, owner);
  const cookies: Record<string, string | undefined> = { nobody: undefined, technician: await h.signIn("technician@example.co.za"), office: await h.signIn("office@example.co.za"), owner };
  /** A route with made-up ids, so nothing is found or changed. What counts is whether the person gets past the door. */
  const ask = async (route: string, who: string, extra: Record<string, string> = {}) => {
    const [method, path] = route.split(" ") as [string, string];
    const address = path.replace(/:action\{.*\}/, "step").replace(/:\w+/g, "missing");
    return h.callRaw(method, `/api${address}`, method === "GET" || method === "DELETE" ? undefined : "{}", { "content-type": "application/json", ...extra }, cookies[who]);
  };
  return { h, ask };
}

afterEach(() => vi.restoreAllMocks());

describe("every route", () => {
  it("lets in only who may use it", async () => {
    const { h, ask } = await setup();
    const routes = routesOf(h);
    expect(routes.filter((r) => [...OPEN, ...SIGNED_IN, ...OWNER].includes(r))).toEqual([...OPEN, ...SIGNED_IN, ...OWNER].sort());
    const office = routes.filter(isOfficeRoute);
    expect(office.length).toBeGreaterThan(30);
    // One example of each, so that a list that is wrong can't make the whole test empty.
    for (const r of ["GET /jobs", "GET /contacts/:id", "GET /schedule", "PATCH /parts/:id", "GET /jobs/:id/timeline", "GET /todos", "GET /staff"]) expect(office).toContain(r);

    for (const route of routes.filter((r) => !OPEN.includes(r))) {
      const refused = async (who: string) => {
        const { status } = await ask(route, who);
        return status === 401 || status === 403 ? status : null;
      };
      const isOwners = OWNER.includes(route);
      const expected = { nobody: 401, technician: isOwners || isOfficeRoute(route) ? 403 : null, office: isOwners ? 403 : null, owner: null };
      const got = { nobody: await refused("nobody"), technician: await refused("technician"), office: await refused("office"), owner: await refused("owner") };
      expect([route, got]).toEqual([route, expected]);
    }
  });

  it("refuses a made-up session, and an unknown address without a sign-in", async () => {
    const { h } = await setup();
    for (const path of ["/api/jobs", "/api/nothing-here"]) {
      expect((await h.call("GET", path)).status).toBe(401);
      expect((await h.call("GET", path, undefined, "hh_session=made-up")).status).toBe(401);
    }
  });

  it("answers with headers that keep it off the device and out of other websites", async () => {
    const { h, ask } = await setup();
    for (const route of routesOf(h)) {
      const { headers } = await ask(route, "owner");
      expect([route, headers.get("cache-control"), headers.get("x-content-type-options"), headers.get("x-frame-options"), headers.get("referrer-policy")]).toEqual([route, "no-store", "nosniff", "DENY", "no-referrer"]);
      expect(headers.get("content-security-policy")).toMatch(/^default-src 'none';.*frame-ancestors 'none'/);
      expect(headers.get("access-control-allow-origin")).toBeNull();
    }
  });
});

describe("what goes wrong", () => {
  it("says nothing about a client, to the screen or in the log", async () => {
    const h = harness();
    h.app.get("/contacts/:id/broken", () => { throw new TypeError("Nandi Example, 14 Kettle Lane"); });
    const owner = await h.setupOwner();
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await h.callRaw("GET", `/api/contacts/${crypto.randomUUID()}/broken?q=Nandi`, undefined, {}, owner);
    expect([res.status, await res.text()]).toEqual([500, '{"error":"server_error"}']);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(logged).toHaveBeenCalledTimes(1);
    const log = logged.mock.calls.flat().join(" ");
    expect(log).toMatch(/^GET \/api\/contacts\/:id\/broken: TypeError\n\s+at /);
    expect(log).not.toMatch(/Nandi|Kettle/);
  });

  it("an email that can't be sent leaves the address out of the log", async () => {
    const { h } = await setup();
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    h.deps.mailer.send = async () => Promise.reject(new Error("office@example.co.za is refused"));
    const later: Promise<unknown>[] = [];
    await h.app.fetch(
      new Request("https://app.test/api/auth/request-code", { method: "POST", body: JSON.stringify({ email: "office@example.co.za" }) }),
      env,
      { waitUntil: (p: Promise<unknown>) => void later.push(p), passThroughOnException() {}, props: {} } as unknown as ExecutionContext,
    );
    await Promise.all(later);
    expect(logged).toHaveBeenCalledTimes(1);
    expect(logged.mock.calls.flat().join(" ")).not.toContain("example.co.za");
  });
});

describe("the database", () => {
  it("has no place for an ID, card or bank account number", async () => {
    const { results } = await env.DB.prepare(
      "SELECT m.name || '.' || c.name AS field FROM sqlite_master m JOIN pragma_table_info(m.name) c WHERE m.type = 'table' AND m.name NOT LIKE '\\_cf\\_%' ESCAPE '\\'",
    ).all<{ field: string }>();
    expect(results.length).toBeGreaterThan(100);
    expect(results.map((r) => r.field).filter((f) => /id_?number|identity|passport|card|bank|account_n|iban|cvv/i.test(f))).toEqual([]);
  });
});
