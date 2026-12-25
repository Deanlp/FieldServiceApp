import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { MAX_TRIES_PER_HOUR, networkOf } from "../../src/worker/sign-in-limit";
import { NIGHTLY } from "../../src/worker/scheduled";
import { harness } from "../support/auth";

const from = (ip: string) => ({ "cf-connecting-ip": ip });
const count = async (table: string) => (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())!.n;

describe("asking for a sign-in code", () => {
  it("answers every address the same way, before anything is looked up or emailed", async () => {
    const h = harness();
    await h.setupOwner("owner@example.co.za");
    const sent = h.deps.calls.sentEmails.length;
    const codes = await count("sign_in_code");
    // The mail service hangs until the test lets it go.
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    const send = h.deps.mailer.send;
    h.deps.mailer.send = async (m) => {
      await held;
      return send(m);
    };

    const answers = [];
    const later: Promise<unknown>[] = [];
    for (const email of ["owner@example.co.za", "stranger@example.com"]) {
      const res = await h.app.fetch(
        new Request("https://app.test/api/auth/request-code", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email }) }),
        env,
        { waitUntil: (p: Promise<unknown>) => void later.push(p), passThroughOnException() {}, props: {} } as unknown as ExecutionContext,
      );
      answers.push({ status: res.status, headers: [...res.headers], body: await res.text() });
    }

    expect(answers[0]).toEqual(answers[1]);
    expect(answers[0]).toMatchObject({ status: 200, body: '{"ok":true}' });
    expect(later).toHaveLength(2); // the same background step for both
    expect(h.deps.calls.sentEmails.length).toBe(sent);
    release();
    await Promise.all(later);
    expect(h.deps.calls.sentEmails.slice(sent).map((m) => m.to)).toEqual([["owner@example.co.za"]]);
    expect(await count("sign_in_code")).toBe(codes + 1);
  });

  it("limits tries per network, whoever the code is for", async () => {
    const h = harness();
    for (let i = 0; i < MAX_TRIES_PER_HOUR; i++) {
      expect((await h.call("POST", "/api/auth/request-code", { email: `person${i}@example.com` }, undefined, from("192.0.2.1"))).status).toBe(200);
    }
    const blocked = await h.call("POST", "/api/auth/request-code", { email: "person@example.com" }, undefined, from("192.0.2.1"));
    expect(blocked).toMatchObject({ status: 429, body: { error: "too_many_tries" } });

    expect((await h.call("POST", "/api/auth/request-code", { email: "person@example.com" }, undefined, from("192.0.2.2"))).status).toBe(200);
    h.deps.clock.advanceMinutes(60);
    expect((await h.call("POST", "/api/auth/request-code", { email: "person@example.com" }, undefined, from("192.0.2.1"))).status).toBe(200);
  });
});

describe("entering a sign-in code", () => {
  it("counts wrong codes per network and then refuses even a right one from there", async () => {
    const h = harness();
    await h.setupOwner("owner@example.co.za");
    for (let i = 0; i < MAX_TRIES_PER_HOUR; i++) {
      expect((await h.call("POST", "/api/auth/verify", { email: `person${i}@example.com`, code: "123456" }, undefined, from("192.0.2.1"))).status).toBe(401);
    }
    await h.call("POST", "/api/auth/request-code", { email: "owner@example.co.za" }, undefined, from("192.0.2.2"));
    const right = { email: "owner@example.co.za", code: h.lastCodeSentTo("owner@example.co.za") };

    expect((await h.call("POST", "/api/auth/verify", right, undefined, from("192.0.2.1"))).status).toBe(429);
    expect((await h.call("POST", "/api/auth/verify", right, undefined, from("192.0.2.2"))).status).toBe(200);
  });

  it("counts tries that arrive together one by one, and lets a code in once", async () => {
    const h = harness();
    await h.setupOwner("owner@example.co.za");
    const ask = () => h.call("POST", "/api/auth/request-code", { email: "owner@example.co.za" });
    const enter = (code: string) => h.call("POST", "/api/auth/verify", { email: "owner@example.co.za", code });
    const tries = async () => (await env.DB.prepare("SELECT failed_attempts AS n FROM sign_in_code ORDER BY rowid DESC LIMIT 1").first<{ n: number }>())!.n;

    await ask();
    const right = h.lastCodeSentTo("owner@example.co.za");
    const wrong = right === "000000" ? "111111" : "000000";
    const answers = await Promise.all(Array.from({ length: 12 }, () => enter(wrong)));
    expect(answers.map((a) => a.status)).toEqual(Array(12).fill(401));
    expect(await tries()).toBe(5);
    expect((await enter(right)).status).toBe(401);

    await ask();
    const next = h.lastCodeSentTo("owner@example.co.za");
    const together = await Promise.all([enter(next), enter(next), enter(next)]);
    expect(together.map((a) => a.status).sort()).toEqual([200, 401, 401]);

    // Four codes so far, two of them for the first login: one more fits in the hour, however fast they are asked for.
    const sent = h.deps.calls.sentEmails.length;
    await Promise.all(Array.from({ length: 6 }, ask));
    expect(h.deps.calls.sentEmails.length).toBe(sent + 1);
  });

  it("gives the same answer for an unknown address, a person without a code and a wrong code", async () => {
    const h = harness();
    const owner = await h.setupOwner("owner@example.co.za");
    await h.call("POST", "/api/users", { name: "New", email: "new@example.co.za", role: "office" }, owner);
    await h.call("POST", "/api/auth/request-code", { email: "owner@example.co.za" });
    const wrong = h.lastCodeSentTo("owner@example.co.za") === "000000" ? "111111" : "000000";

    const answers = [];
    for (const email of ["stranger@example.com", "new@example.co.za", "owner@example.co.za", ""]) answers.push(await h.call("POST", "/api/auth/verify", { email, code: wrong }));

    expect(new Set(answers.map((a) => JSON.stringify(a))).size).toBe(1);
    expect(answers[0]).toMatchObject({ status: 401, body: { error: "invalid_code" } });
  });
});

describe("networkOf", () => {
  it.each([
    ["192.0.2.1", "192.0.2.1"],
    ["2001:db8:1:2:3:4:5:6", "2001:db8:1:2::/64"],
    ["2001:DB8:1:2::9", "2001:db8:1:2::/64"],
    ["2001:db8::9", "2001:db8:0:0::/64"],
    ["2001:0db8:0001:0002::", "2001:db8:1:2::/64"],
    ["::1", "0:0:0:0::/64"],
    [undefined, "unknown"],
  ])("%s", (ip, network) => expect(networkOf(ip)).toBe(network));
});

describe("the nightly run", () => {
  it("deletes codes, sessions and counts that have run out, and keeps the rest", async () => {
    const h = harness();
    const owner = await h.setupOwner("owner@example.co.za");
    await h.call("POST", "/api/users", { name: "Tech", email: "tech@example.co.za", role: "technician" }, owner);
    const tech = await h.signIn("tech@example.co.za");
    h.deps.clock.advanceDays(15); // the Office session has ended, the Technician's hasn't
    await h.call("POST", "/api/auth/request-code", { email: "owner@example.co.za" });
    const code = h.lastCodeSentTo("owner@example.co.za");

    await h.scheduled(NIGHTLY);

    expect([await count("sign_in_code"), await count("user_session"), await count("sign_in_try")]).toEqual([1, 1, 1]);
    expect((await h.call("GET", "/api/me", undefined, tech)).status).toBe(200);
    expect((await h.call("POST", "/api/auth/verify", { email: "owner@example.co.za", code })).status).toBe(200);
  });

  it("keeps codes from the last hour, so the limit per person still holds", async () => {
    const h = harness();
    await h.setupOwner("owner@example.co.za");
    for (let i = 0; i < 4; i++) await h.call("POST", "/api/auth/request-code", { email: "owner@example.co.za" });
    h.deps.clock.advanceMinutes(30);
    await h.scheduled(NIGHTLY);
    const sent = h.deps.calls.sentEmails.length;

    await h.call("POST", "/api/auth/request-code", { email: "owner@example.co.za" });

    expect(h.deps.calls.sentEmails.length).toBe(sent);
  });
});
