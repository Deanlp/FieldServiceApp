import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { MAX_TRIES_PER_HOUR } from "../../src/worker/sign-in-limit";
import { harness, SETUP_TOKEN } from "../support/auth";

describe("the first login", () => {
  const owner = { name: "Owner", email: "owner@example.co.za" };
  const users = async () => (await env.DB.prepare("SELECT COUNT(*) AS n FROM app_user").first<{ n: number }>())!.n;
  const setUp = (h: ReturnType<typeof harness>, body: object = owner, key = SETUP_TOKEN) => h.call("POST", "/api/setup", body, undefined, { "x-setup-token": key });

  it("names the app in the email with the code", async () => {
    const h = harness();
    await h.setupOwner();
    expect(h.deps.calls.sentEmails[0]!.subject).toMatch(/^Your Happy Appliances sign-in code: \d{6}$/);
  });

  it("needs the setup key, and emails a code straight away", async () => {
    const h = harness();
    expect((await h.call("POST", "/api/setup", owner)).status).toBe(403);
    expect((await setUp(h, owner, "another-key-of-the-same-size")).status).toBe(403);
    expect(await users()).toBe(0);

    expect(await setUp(h)).toMatchObject({ status: 201, body: { code: "sent" } });
    expect((await h.call("POST", "/api/auth/verify", { email: owner.email, code: h.lastCodeSentTo(owner.email) })).body).toMatchObject({ isOwner: true });
  });

  it("can be made again until somebody has signed in, and never after that", async () => {
    const h = harness();
    await setUp(h, { name: "Owner", email: "onwer@example.co.za" }); // a typing mistake
    const lost = h.lastCodeSentTo("onwer@example.co.za");
    expect((await setUp(h)).status).toBe(201);
    expect(await users()).toBe(1);
    expect((await h.call("POST", "/api/auth/verify", { email: "onwer@example.co.za", code: lost })).status).toBe(401);

    await h.signIn(owner.email);
    expect((await setUp(h, { name: "Other", email: "other@example.co.za" })).body).toEqual({ error: "already_set_up" });
  });

  it("is offered only until somebody has signed in", async () => {
    const h = harness();
    const open = async () => (await h.call("GET", "/api/setup")).body;
    expect(await open()).toEqual({ open: true });
    await setUp(h);
    expect(await open()).toEqual({ open: true });
    await h.signIn(owner.email);
    expect(await open()).toEqual({ open: false });
  });

  it("says so when the email service isn't set up, or refuses", async () => {
    const h = harness();
    const { send } = h.deps.mailer;
    h.deps.mailer.ready = false;
    expect((await setUp(h)).body).toMatchObject({ code: "email_not_set_up" });
    for (const email of [owner.email, "stranger@example.com"]) expect(await h.call("POST", "/api/auth/request-code", { email })).toMatchObject({ status: 503, body: { error: "email_not_set_up" } });
    h.deps.mailer.ready = true;
    h.deps.mailer.send = async () => Promise.reject(new Error("refused"));
    expect((await setUp(h)).body).toMatchObject({ code: "refused" });
    h.deps.mailer.send = send;
    expect((await setUp(h)).body).toMatchObject({ code: "sent" });
  });

  it("refuses a key that is too short, and one that isn't set", async () => {
    for (const [key, error] of [["too-short", "setup_key_too_short"], ["", "forbidden"], [undefined, "forbidden"]] as const) {
      const h = harness();
      const res = await h.app.fetch(new Request("https://app.test/api/setup", { method: "POST", headers: { "x-setup-token": key ?? "undefined" }, body: JSON.stringify(owner) }), { ...env, SETUP_TOKEN: key });
      expect([res.status, await res.json()]).toEqual([403, { error }]);
    }
  });

  it("counts wrong keys, like wrong codes", async () => {
    const h = harness();
    for (let i = 0; i < MAX_TRIES_PER_HOUR; i++) expect((await setUp(h, owner, `wrong-key-number-${i}-long`)).status).toBe(403);
    expect((await setUp(h)).body).toEqual({ error: "too_many_tries" });
    h.deps.clock.advanceMinutes(60);
    expect((await setUp(h)).status).toBe(201);
  });
});

describe("signing in with an emailed code", () => {
  it("emails a 6-digit code and signs the user in with it", async () => {
    const h = harness();
    const cookie = await h.setupOwner("Owner@Example.co.za");

    const me = await h.call("GET", "/api/me", undefined, cookie);
    expect(me.status).toBe(200);
    expect(me.body).toMatchObject({ name: "Owner", email: "owner@example.co.za", role: "office", isOwner: true });
  });

  it("gives the same answer for unknown emails and sends nothing", async () => {
    const h = harness();
    await h.setupOwner();
    const sentBefore = h.deps.calls.sentEmails.length;

    const res = await h.call("POST", "/api/auth/request-code", { email: "stranger@example.com" });

    expect(res).toMatchObject({ status: 200, body: { ok: true } });
    expect(h.deps.calls.sentEmails.length).toBe(sentBefore);
  });

  it("rejects a wrong code", async () => {
    const h = harness();
    await h.call("POST", "/api/setup", { name: "Owner", email: "owner@example.co.za" }, undefined, { "x-setup-token": SETUP_TOKEN });
    await h.call("POST", "/api/auth/request-code", { email: "owner@example.co.za" });
    const right = h.lastCodeSentTo("owner@example.co.za");
    const wrong = right === "000000" ? "111111" : "000000";

    const res = await h.call("POST", "/api/auth/verify", { email: "owner@example.co.za", code: wrong });

    expect(res.status).toBe(401);
    expect(res.setCookie).toBeNull();
  });

  it("rejects a code that has already been used", async () => {
    const h = harness();
    await h.setupOwner("owner@example.co.za");
    const used = h.lastCodeSentTo("owner@example.co.za");

    const res = await h.call("POST", "/api/auth/verify", { email: "owner@example.co.za", code: used });

    expect(res.status).toBe(401);
  });

  it("rejects a code after 10 minutes", async () => {
    const h = harness();
    await h.call("POST", "/api/setup", { name: "Owner", email: "owner@example.co.za" }, undefined, { "x-setup-token": SETUP_TOKEN });
    await h.call("POST", "/api/auth/request-code", { email: "owner@example.co.za" });
    h.deps.clock.advanceMinutes(11);

    const res = await h.call("POST", "/api/auth/verify", { email: "owner@example.co.za", code: h.lastCodeSentTo("owner@example.co.za") });

    expect(res.status).toBe(401);
  });

  it("stops sending codes after 5 requests in an hour", async () => {
    const h = harness();
    await h.call("POST", "/api/setup", { name: "Owner", email: "owner@example.co.za" }, undefined, { "x-setup-token": SETUP_TOKEN });
    for (let i = 0; i < 7; i++) await h.call("POST", "/api/auth/request-code", { email: "owner@example.co.za" });

    expect(h.deps.calls.sentEmails.filter((m) => m.to.includes("owner@example.co.za")).length).toBe(5);
  });

  it("locks a code after 5 wrong attempts", async () => {
    const h = harness();
    await h.call("POST", "/api/setup", { name: "Owner", email: "owner@example.co.za" }, undefined, { "x-setup-token": SETUP_TOKEN });
    await h.call("POST", "/api/auth/request-code", { email: "owner@example.co.za" });
    const right = h.lastCodeSentTo("owner@example.co.za");
    const wrong = right === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i++) await h.call("POST", "/api/auth/verify", { email: "owner@example.co.za", code: wrong });

    const res = await h.call("POST", "/api/auth/verify", { email: "owner@example.co.za", code: right });

    expect(res.status).toBe(401);
  });

  it("signs out", async () => {
    const h = harness();
    const cookie = await h.setupOwner();

    await h.call("POST", "/api/auth/sign-out", undefined, cookie);

    expect((await h.call("GET", "/api/me", undefined, cookie)).status).toBe(401);
  });
});

describe("sessions", () => {
  it("rejects requests without a session", async () => {
    const h = harness();
    expect((await h.call("GET", "/api/me")).status).toBe(401);
    expect((await h.call("GET", "/api/users")).status).toBe(401);
  });

  it("keeps Technicians signed in for 90 days and Office users for 14", async () => {
    const h = harness();
    const owner = await h.setupOwner();
    await h.call("POST", "/api/users", { name: "Tech", email: "tech@example.co.za", role: "technician" }, owner);
    const tech = await h.signIn("tech@example.co.za");

    h.deps.clock.advanceDays(15);
    expect((await h.call("GET", "/api/me", undefined, owner)).status).toBe(401);
    expect((await h.call("GET", "/api/me", undefined, tech)).status).toBe(200);

    h.deps.clock.advanceDays(76);
    expect((await h.call("GET", "/api/me", undefined, tech)).status).toBe(401);
  });
});

describe("managing users", () => {
  it("lets the owner add users who can then sign in", async () => {
    const h = harness();
    const owner = await h.setupOwner();

    const added = await h.call("POST", "/api/users", { name: "TechOne", email: "techone@example.co.za", role: "technician" }, owner);
    expect(added.status).toBe(201);

    const tech = await h.signIn("techone@example.co.za");
    const me = await h.call("GET", "/api/me", undefined, tech);
    expect(me.body).toMatchObject({ name: "TechOne", role: "technician", isOwner: false });

    const list = await h.call("GET", "/api/users", undefined, owner);
    expect(list.body.map((u: { email: string }) => u.email)).toEqual(["owner@example.co.za", "techone@example.co.za"]);
  });

  it("refuses a duplicate email", async () => {
    const h = harness();
    const owner = await h.setupOwner();
    await h.call("POST", "/api/users", { name: "A", email: "a@example.co.za", role: "office" }, owner);

    const dup = await h.call("POST", "/api/users", { name: "A again", email: "A@example.co.za", role: "office" }, owner);

    expect(dup.status).toBe(409);
  });

  it("only the owner can manage users", async () => {
    const h = harness();
    const owner = await h.setupOwner();
    await h.call("POST", "/api/users", { name: "Tech", email: "tech@example.co.za", role: "technician" }, owner);
    await h.call("POST", "/api/users", { name: "Admin", email: "admin@example.co.za", role: "office" }, owner);
    const tech = await h.signIn("tech@example.co.za");
    const admin = await h.signIn("admin@example.co.za");

    expect((await h.call("GET", "/api/users", undefined, tech)).status).toBe(403);
    expect((await h.call("POST", "/api/users", { name: "X", email: "x@example.co.za", role: "office" }, admin)).status).toBe(403);
  });
});
