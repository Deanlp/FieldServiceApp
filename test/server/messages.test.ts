import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { copiedVisit, technicianWords } from "../../src/domain/bigin-job";
import { harness } from "../support/auth";

/** Writing a client message, and noting that somebody opened it in WhatsApp (#42). The test's clock starts on 2 November 2026. */

const TODAY = "2026-11-02";
type Person = { role: string; name: string; phone: string | null; greeting: string | null; texts: Record<string, string> };

async function setup() {
  const h = harness();
  const owner = await h.setupOwner();
  const raw = (method: string, path: string, body?: unknown, cookie = owner) => h.call(method, `/api${path}`, body, cookie);
  const call = async (method: string, path: string, body?: unknown, cookie = owner) => {
    const res = await raw(method, path, body, cookie);
    if (res.status >= 300) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(res.body)}`);
    return res.body;
  };
  const contact = async (name: string, phones: string[], more: object = {}) => (await call("POST", "/contacts", { kind: "person", name, phones, ...more })).contact as { id: string };
  const tech = async (name: string) => {
    const email = `${name.split(" ")[0]!.toLowerCase()}@example.co.za`;
    const { id } = await call("POST", "/users", { name, email, role: "technician" });
    return { id: id as string, cookie: await h.signIn(email) };
  };
  await call("PATCH", "/settings", { fee: "123", coverPeriod: "a made-up time" });
  const nandi = await contact("Nandi Example", ["021 555 0000", "082 555 0101"]);
  const agent = await contact("Peter Sample", ["083 555 0122"]);
  const tumi = await tech("Tumi Technician");
  const job = await call("POST", "/jobs", {
    customerId: nandi.id, payerId: agent.id, serviceAddress: { line: "14 Kettle Lane", suburb: "Milkwood" }, gateCode: "#4321", payerReference: "WO-88",
    appliance: { type: "Oven", brand: "SMEG" }, reportedFault: "Cold", feeBeforeVisit: false,
  });
  const book = async (technicianId = tumi.id, date = TODAY) => (await call("POST", `/jobs/${job.id}/visits`, { technicianId, date })).id as string;
  const finish = async (visit: string, body: object) => {
    await call("POST", `/my/visits/${visit}/close-out`, { result: "partsNeeded" in body ? "Parts needed" : "Finished", ...body }, tumi.cookie);
  };
  const write = () => call("GET", `/jobs/${job.id}/messages/new`);
  const notes = () => call("GET", `/jobs/${job.id}/messages`);
  const rows = async () => (await env.DB.prepare("SELECT * FROM client_message ORDER BY rowid").all()).results;
  return { h, owner, raw, call, contact, tech, nandi, agent, tumi, job, book, finish, write, notes, rows };
}

const say = (to: string, more: object = {}) => ({ kind: "booked", to, text: "Hi Nandi,\n\nit's booked for José's visit.", ...more });

describe("writing a message", () => {
  it("gives every message for both people, with what the Job knows", async () => {
    const t = await setup();
    await t.book();
    const { number, appliance, suggested, kinds, people } = await t.write();
    expect({ number, appliance, suggested }).toEqual({ number: t.job.number, appliance: { type: "Oven", brand: "SMEG" }, suggested: "booked" });
    expect(kinds.map((k: any) => [k.key, k.to])).toEqual([
      ["received-partner", ["atAddress"]], ["booked", ["atAddress"]], ["on-the-way", ["atAddress"]], ["quote", ["billing"]], ["parts-ordered", ["atAddress"]],
      ["parts-delayed", ["atAddress"]], ["parts-arrived", ["atAddress"]], ["finished", ["atAddress", "billing"]],
    ]);
    const [home, bill] = people as [Person, Person];
    expect([home, bill].map(({ texts: _, ...p }) => p)).toEqual([
      { role: "atAddress", name: "Nandi Example", phone: "+27825550101", greeting: "Nandi" }, // the cell phone, not the landline before it
      { role: "billing", name: "Peter Sample", phone: "+27835550122", greeting: "Peter" },
    ]);
    expect(home.texts.booked).toMatch(/^Hi Nandi, your visit for the oven is booked for Monday 2 November\. Tumi Technician will be coming\./);
    expect(bill.texts.booked).toBe(home.texts.booked!.replace("Nandi", "Peter"));
    expect(home.texts["on-the-way"]).toContain("it's Tumi Technician from Happy Appliances");
  });

  it("never holds the gate code or the billing contact's reference", async () => {
    const t = await setup();
    const visit = await t.book();
    const all = JSON.stringify([await t.write(), await t.notes(), await t.call("GET", `/my/visits/${visit}/messages/new`, undefined, t.tumi.cookie)]);
    for (const secret of ["4321", "WO-88", "Kettle"]) expect(all).not.toContain(secret);
  });

  it("asks for the fee only when the client pays, and has one line for one person", async () => {
    const t = await setup();
    const job = await t.call("POST", "/jobs", { customerId: t.nandi.id, serviceAddress: { line: "", suburb: "Milkwood" }, appliance: { type: "Oven" }, reportedFault: "Cold" });
    const { suggested, kinds, people } = await t.call("GET", `/jobs/AR${job.number}/messages/new`);
    expect(suggested).toBe("received-client");
    expect(kinds.map((k: any) => k.key)).not.toContain("received-partner");
    expect(kinds[0].label).toBe("Job received");
    expect(new Set(kinds.map((k: any) => k.to.join()))).toEqual(new Set(["atAddress"]));
    expect(people).toHaveLength(1);
    expect(people[0].texts["received-client"]).toContain("The assessment fee is R123.");
  });

  it("puts the last report and the cover in Job finished, and the parts' date in Parts ordered", async () => {
    const t = await setup();
    await t.finish(await t.book(), { workNotes: "We need a new element.", partsNeeded: [{ partNumber: "1", description: "Element", quantity: 1 }] });
    expect((await t.write()).suggested).toBe("quote");
    const { needed } = await t.call("GET", `/jobs/${t.job.id}/parts-orders`);
    await t.call("POST", `/jobs/${t.job.id}/parts-orders`, { supplier: "Demo", expectedDate: "2026-11-09", parts: [{ partNumber: "1", description: "Element", quantity: 1, visitPartId: needed[0].id }] });
    const waiting = await t.write();
    expect([waiting.suggested, waiting.people[0].texts["parts-ordered"]]).toEqual(["parts-ordered", expect.stringContaining("around 9 November.")]);
    const { orders } = await t.call("GET", `/jobs/${t.job.id}/parts-orders`);
    await t.call("PATCH", `/parts-orders/${orders[0].id}`, { arrived: true });
    expect((await t.write()).suggested).toBe("parts-arrived");
    t.h.deps.clock.advanceDays(1);
    await t.finish(await t.book(t.tumi.id, "2026-11-03"), { workNotes: "Replaced the element and tested it." });
    const done = await t.write();
    expect(done.suggested).toBe("finished");
    expect(done.people[1].texts.finished).toMatch(/^Hi Peter, your oven is done\. Here's what we did: Replaced the element and tested it\. Our workmanship is covered for a made-up time\./);
  });
});

describe("noting a message on the Job", () => {
  it("says which one, for whom, the final text, by whom and when", async () => {
    const t = await setup();
    expect(await t.notes()).toEqual({ suggested: "received-partner", opened: [] });
    await t.call("POST", `/jobs/AR${t.job.number}/messages`, say("atAddress"));
    t.h.deps.clock.advanceMinutes(5);
    await t.call("POST", `/jobs/${t.job.id}/messages`, say("billing", { kind: "quote", text: "  Hi Peter,\r\nthe quote  " }));
    const { opened } = await t.notes();
    const now = t.h.deps.clock.now();
    expect(opened.map(({ id: _, ...m }: any) => m)).toEqual([
      { label: "Quote ready", to: "Peter Sample", phone: "+27835550122", text: "Hi Peter,\nthe quote", at: now, by: "Owner" },
      { label: "Visit booked", to: "Nandi Example", phone: "+27825550101", text: "Hi Nandi,\n\nit's booked for José's visit.", at: now - 5 * 60_000, by: "Owner" },
    ]);
    // The name stays as it was then.
    await t.call("PATCH", `/contacts/${t.nandi.id}`, { kind: "person", name: "Nandi Changed", phones: ["084 555 0133"] });
    expect((await t.notes()).opened[1]).toMatchObject({ to: "Nandi Example", phone: "+27825550101" });
  });

  it("changes nothing else, and sends nothing", async () => {
    const t = await setup();
    const before = [await t.call("GET", `/jobs/${t.job.id}`), await t.call("GET", `/jobs/${t.job.id}/timeline`)];
    const sent = JSON.stringify(t.h.deps.calls);
    await t.call("POST", `/jobs/${t.job.id}/messages`, say("atAddress"));
    expect([await t.call("GET", `/jobs/${t.job.id}`), await t.call("GET", `/jobs/${t.job.id}/timeline`)]).toEqual(before);
    expect(JSON.stringify(t.h.deps.calls)).toBe(sent);
  });

  it.each<[string, object, number, string]>([
    ["another kind", { kind: "advert" }, 400, "unknown_message"],
    ["no kind", { kind: null }, 400, "unknown_message"],
    ["nobody", { to: "partner" }, 400, "unknown_recipient"],
    ["no text", { text: " \n " }, 400, "text_required"],
    ["far too long a text", { text: "x".repeat(6001) }, 400, "text_too_long"],
  ])("refuses %s", async (_, wrong, status, error) => {
    const t = await setup();
    expect(await t.raw("POST", `/jobs/${t.job.id}/messages`, say("atAddress", wrong))).toMatchObject({ status, body: { error } });
    expect(await t.rows()).toEqual([]);
  });

  it("refuses a number that isn't valid, and shows it as it was typed", async () => {
    const t = await setup();
    await env.DB.prepare("UPDATE contact_phone SET e164 = NULL, as_typed = '072 555 014 (old)' WHERE contact_id = ?").bind(t.nandi.id).run();
    await env.DB.prepare("DELETE FROM contact_phone WHERE contact_id = ?").bind(t.agent.id).run();
    expect((await t.write()).people.map((p: Person) => p.phone)).toEqual(["072 555 014 (old)", null]);
    for (const to of ["atAddress", "billing"]) expect((await t.raw("POST", `/jobs/${t.job.id}/messages`, say(to))).body).toEqual({ error: "check_number" });
    expect(await t.rows()).toEqual([]);
  });
});

describe("a technician", () => {
  it("has only On the way and Job finished, in their own name, on a visit of their own", async () => {
    const t = await setup();
    const first = await t.tech("Themba Technician");
    await t.call("POST", `/my/visits/${await t.book(first.id)}/close-out`, { result: "Finished", workNotes: "x" }, first.cookie);
    const visit = await t.book(t.tumi.id, "2026-11-04");
    const mine = await t.call("GET", `/my/visits/${visit}/messages/new`, undefined, t.tumi.cookie);
    expect([mine.suggested, mine.kinds.map((k: any) => k.key), Object.keys(mine.people[0].texts)]).toEqual(["on-the-way", ["on-the-way", "finished"], ["on-the-way", "finished"]]);
    expect(mine.people[0].texts["on-the-way"]).toContain("it's Tumi Technician from");
    await t.call("POST", `/my/visits/${visit}/messages`, say("atAddress", { kind: "on-the-way" }), t.tumi.cookie);
    expect((await t.notes()).opened[0]).toMatchObject({ label: "On the way", to: "Nandi Example", by: "Tumi Technician" });
  });

  it("can't open any other message, whatever the route", async () => {
    const t = await setup();
    const visit = await t.book();
    for (const kind of ["received-client", "received-partner", "booked", "quote", "parts-ordered", "parts-delayed", "parts-arrived"]) {
      expect([kind, await t.raw("POST", `/my/visits/${visit}/messages`, say("atAddress", { kind }), t.tumi.cookie)]).toMatchObject([kind, { status: 403, body: { error: "forbidden" } }]);
    }
    for (const [method, path] of [["GET", "messages"], ["GET", "messages/new"], ["POST", "messages"]] as const) {
      expect((await t.raw(method, `/jobs/${t.job.id}/${path}`, method === "POST" ? say("atAddress", { kind: "on-the-way" }) : undefined, t.tumi.cookie)).status).toBe(403);
    }
    expect(await t.rows()).toEqual([]);
  });

  it("can't on somebody else's visit, even on the same Job", async () => {
    const t = await setup();
    await t.finish(await t.book(), { workNotes: "x" });
    const theirs = await t.book((await t.tech("Themba Technician")).id);
    expect((await t.raw("GET", `/my/visits/${theirs}/messages/new`, undefined, t.tumi.cookie)).status).toBe(404);
    expect((await t.raw("POST", `/my/visits/${theirs}/messages`, say("atAddress", { kind: "on-the-way" }), t.tumi.cookie)).status).toBe(404);
    expect(await t.rows()).toEqual([]);
  });

  it("is offered Job finished only once it is", async () => {
    const t = await setup();
    const offered = async (visit: string) => (await t.call("GET", `/my/visits/${visit}/messages/new`, undefined, t.tumi.cookie)).suggested;
    const first = await t.book();
    await t.finish(first, { workNotes: "Needs a part", partsNeeded: [{ partNumber: "1", description: "Element", quantity: 1 }] });
    expect(await offered(first)).toBeNull();
    const second = await t.book();
    await t.finish(second, { workNotes: "Fitted it" });
    await env.DB.prepare("UPDATE visit_part SET kind = 'used'").run();
    expect(await offered(second)).toBe("finished");
  });
});

describe("a Job that is still copied from Bigin", () => {
  async function copied() {
    const t = await setup();
    const visit = await t.book();
    await t.finish(visit, { workNotes: "x" });
    const planned = await t.book(t.tumi.id, "2026-11-05");
    const { notes } = copiedVisit({ id: "1", ServiceREport: "The element is burnt through.\nOrdered a new one.", Primary_Cause_of_Failure: "Old age", Repair_Status: "Repair NOT Complete" } as any);
    await env.DB.batch([
      env.DB.prepare("INSERT INTO job_bigin (job_id, business_id, bigin_id, stage, part_status, hash, copied_at) VALUES (?, 'happy-appliances', 'b1', 'Parts Ordered', 'Ordered', '', 0)").bind(t.job.id),
      env.DB.prepare("UPDATE job SET status = 'Waiting for parts' WHERE id = ?").bind(t.job.id),
      env.DB.prepare("UPDATE visit SET work_notes = ? WHERE id = ?").bind(notes, visit),
      env.DB.prepare("INSERT INTO visit_bigin (visit_id, business_id, bigin_id, technician_name, hash, copied_at) VALUES (?1, 'happy-appliances', ?1, 'Old Hand', '', 0)").bind(visit),
      env.DB.prepare("INSERT INTO visit_bigin (visit_id, business_id, bigin_id, technician_name, hash, copied_at) VALUES (?1, 'happy-appliances', ?1, 'Old Hand', '', 0)").bind(planned),
    ]);
    return { ...t, planned, notes };
  }

  it("has its messages too, with only the technician's own words", async () => {
    const t = await copied();
    expect(t.notes).toContain("Cause: Old age");
    const { suggested, people } = await t.write();
    expect(suggested).toBe("parts-ordered");
    expect(people[0].texts["parts-ordered"]).toContain("[date]");
    expect(people[0].texts.finished).toContain("Here's what we did: The element is burnt through.\nOrdered a new one. Our workmanship");
    expect(people[0].texts.booked).toContain("Thursday 5 November. Old Hand will be coming.");
  });

  it("can be noted by the office and by its technician, and stays as Bigin has it", async () => {
    const t = await copied();
    await t.call("POST", `/jobs/${t.job.id}/messages`, say("atAddress"));
    await t.call("POST", `/jobs/AR${t.job.number}/messages`, say("atAddress"));
    await t.call("POST", `/my/visits/${t.planned}/messages`, say("atAddress", { kind: "on-the-way" }), t.tumi.cookie);
    expect(await t.rows()).toHaveLength(3);
    expect((await t.raw("PATCH", `/jobs/${t.job.id}`, { reportedFault: "Changed" })).body).toEqual({ error: "change_in_bigin" });
  });

  it("without a report has nothing of what the copy added", () => {
    expect(technicianWords("Tested: the element\nResult in Bigin: Job Complete")).toBeNull();
    expect(technicianWords("All fine: tested it")).toBe("All fine: tested it");
  });
});
