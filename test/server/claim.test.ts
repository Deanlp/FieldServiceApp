import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { harness } from "../support/auth";

async function setup() {
  const h = harness();
  const owner = await h.setupOwner();
  const raw = (method: string, path: string, body?: unknown, cookie = owner) => h.call(method, `/api${path}`, body, cookie);
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await raw(method, path, body);
    if (res.status >= 400) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(res.body)}`);
    return res.body;
  };
  const tech = await call("POST", "/users", { name: "TechOne", email: "techone@example.co.za", role: "technician" });
  const techCookie = await h.signIn("techone@example.co.za");
  const { contact } = await call("POST", "/contacts", { kind: "person", name: "Zoë <Example> & Co", phones: ["082 123 4567"] });
  const newJob = (more = {}) =>
    call("POST", "/jobs", {
      customerId: contact.id, serviceAddress: { line: "14 Kettle Lane", suburb: "Milkwood" }, warranty: true, partnerId: "smeg", partnerReference: "000104",
      appliance: { type: "Oven", brand: "SMEG", model: "OV-DEMO60", serialNumber: "0000604" }, reportedFault: "Not heating", ...more,
    });
  /** A Job with a report of what was done, in To check. */
  const reported = async (more = {}, report: object = { result: "Finished", workNotes: "Fitted a new element" }) => {
    const job = await newJob(more);
    const visit = await call("POST", `/jobs/${job.id}/visits`, { technicianId: tech.id, date: "2026-11-02" });
    await h.call("POST", `/api/my/visits/${visit.id}/close-out`, report, techCookie);
    return job;
  };
  const see = async (id: string) => (({ status, closingReason, closedOn }) => [status, closingReason, closedOn])(await call("GET", `/jobs/${id}`));
  const listed = async (query: string) => (await call("GET", `/jobs?${query}`)).jobs.map((j: { number: number }) => j.number);
  return { h, owner, raw, call, techCookie, newJob, reported, see, listed };
}

/** The files in a zip that isn't packed, by their name. */
function unzip(bytes: Uint8Array): Record<string, string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const text = (from: number, length: number) => new TextDecoder().decode(bytes.subarray(from, from + length));
  const out: Record<string, string> = {};
  for (let at = 0; view.getUint32(at, true) === 0x04034b50; ) {
    const [size, name] = [view.getUint32(at + 18, true), view.getUint16(at + 26, true)];
    out[text(at + 30, name)] = text(at + 30 + name, size);
    at += 30 + name + size;
  }
  return out;
}

describe("checking a finished Job", () => {
  it("a warranty Job waits for the claim, and closes once it is in it", async () => {
    const { call, reported, see } = await setup();
    const job = await reported();
    await call("POST", `/jobs/${job.id}/step`, { step: "checked" });
    expect(await see(job.id)).toEqual(["To submit to SMEG", "Repaired", null]);
    await call("POST", `/jobs/${job.id}/step`, { step: "claimed" });
    expect(await see(job.id)).toEqual(["Closed", "Repaired", "2026-11-02"]);
  });

  it("an out-of-warranty Job of the same partner just closes, with the reason that the technician gave", async () => {
    const { call, reported, see } = await setup();
    const job = await reported({ warranty: false }, { result: "Can't be repaired", workNotes: "The tub is cracked" });
    await call("POST", `/jobs/${job.id}/step`, { step: "checked" });
    expect(await see(job.id)).toEqual(["Closed", "Can't be repaired", "2026-11-02"]);
  });

  it("is refused to a Technician", async () => {
    const { raw, reported, techCookie } = await setup();
    const job = await reported();
    for (const [method, path, body] of [
      ["POST", `/jobs/${job.id}/step`, { step: "checked" }], ["POST", `/jobs/${job.id}/transition`, { to: "Closed", reason: "Repaired" }], ["GET", "/jobs/claim.xlsx", undefined],
      ["GET", `/jobs/${job.id}/books`, undefined], ["POST", `/jobs/${job.id}/books`, { kind: "Quote", number: "1" }],
    ] as const) expect([path, (await raw(method, path, body, techCookie)).status]).toEqual([path, 403]);
  });
});

describe("a closed Job", () => {
  it("has its gate code nowhere in the database any more", async () => {
    const { call, reported } = await setup();
    const job = await reported({ warranty: false, gateCode: "#G4T3#" });
    const { results: tables } = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'").all<{ name: string }>();
    const holding = async () => {
      const out = [];
      for (const { name } of tables) if (JSON.stringify((await env.DB.prepare(`SELECT * FROM "${name}"`).all()).results).includes("G4T3")) out.push(name);
      return out;
    };
    expect(await holding()).toEqual(["job"]);
    await call("POST", `/jobs/${job.id}/step`, { step: "checked" });
    expect(await holding()).toEqual([]);
  });

  it("opens again only with a reason, which is in the history, and without the gate code", async () => {
    const { raw, call, reported, see } = await setup();
    const job = await reported({ warranty: false, gateCode: "4321" });
    await call("POST", `/jobs/${job.id}/step`, { step: "checked" });
    for (const note of [undefined, "  "]) expect((await raw("POST", `/jobs/${job.id}/transition`, { to: "To book", note })).body).toEqual({ error: "note_required" });
    expect((await call("POST", `/jobs/${job.id}/transition`, { to: "To book", note: "It trips again" })).gateCode).toBeNull();
    expect(await see(job.id)).toEqual(["To book", null, null]);
    expect((await call("GET", `/jobs/${job.id}/timeline`)).at(-1)).toMatchObject({ from: "Closed", to: "To book", note: "Moved by hand. It trips again" });
  });

  it("can be found by the month it was closed in", async () => {
    const { raw, call, reported, listed } = await setup();
    const [first, second] = [await reported({ warranty: false }), await reported()];
    await call("POST", `/jobs/${first.id}/step`, { step: "checked" });
    await env.DB.prepare("UPDATE job SET closed_on = '2026-10-31'").run();
    await call("POST", `/jobs/${second.id}/step`, { step: "checked" });
    await call("POST", `/jobs/${second.id}/step`, { step: "claimed" });
    expect(await listed("status=Closed")).toEqual([second.number, first.number]);
    expect([await listed("status=Closed&closed=2026-10"), await listed("status=Closed&closed=2026-11"), await listed("status=Closed&closed=2026-12")]).toEqual([[first.number], [second.number], []]);
    expect(await listed("status=Closed&closed=2026-11&q=milkwood")).toEqual([second.number]);
    expect((await raw("GET", "/jobs?closed=december")).body).toEqual({ error: "invalid_month" });
  });
});

describe("the list for the claim", () => {
  it("is an Excel file with the ticket numbers intact", async () => {
    const { h, owner, call, reported, newJob } = await setup();
    const job = await reported({}, { result: "Finished", workNotes: "Fitted a new element.\nTested it at 200°C, <fine>" });
    await call("POST", `/jobs/${job.id}/step`, { step: "checked" });
    const bare = await newJob({ partnerReference: "=1+1", appliance: { type: "Oven", brand: "Other" } });
    await call("POST", `/jobs/${bare.id}/transition`, { to: "To submit to SMEG" });
    await reported(); // still in To check, so not in it

    const res = await h.callRaw("GET", "/api/jobs/claim.xlsx", undefined, {}, owner);
    expect([res.status, res.headers.get("content-type"), res.headers.get("content-disposition"), res.headers.get("cache-control")]).toEqual([
      200, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", 'attachment; filename="smeg-claim-2026-11-02.xlsx"', "no-store",
    ]);
    const sheet = unzip(new Uint8Array(await res.arrayBuffer()))["xl/worksheets/sheet1.xml"]!;
    const rows = [...sheet.matchAll(/<row>(.*?)<\/row>/gs)].map(([, row]) => [...row!.matchAll(/<c [^>]*?(?:\/>|>(.*?)<\/c>)/gs)].map(([, inside]) => inside?.replace(/<[^>]+>/g, "") ?? null));
    expect(rows).toEqual([
      ["Ticket number", "AR number", "Name", "Appliance", "Serial number", "Visit date", "Report"],
      // 46328 is how Excel counts 2 November 2026.
      ["000104", `AR${job.number}`, "Zoë &lt;Example&gt; &amp; Co", "SMEG Oven OV-DEMO60", "0000604", "46328", "Fitted a new element.\nTested it at 200°C, &lt;fine&gt;"],
      ["=1+1", `AR${bare.number}`, "Zoë &lt;Example&gt; &amp; Co", "Oven", null, null, null],
    ]);
    expect(sheet).toContain('t="inlineStr"><is><t xml:space="preserve">000104<');
    expect(sheet).not.toContain("<f>");
  });
});

describe("the numbers in Zoho Books", () => {
  it("are typed by hand, more than one of each, also on a closed Job, and are in the history", async () => {
    const { raw, call, reported } = await setup();
    const job = await reported({ warranty: false }, { result: "Parts needed", workNotes: "x", partsNeeded: [{ description: "Element" }, { description: "Seal" }] });
    const path = `/jobs/${job.id}/books`;
    expect(await call("GET", path)).toEqual([]);
    await call("POST", path, { kind: "Invoice", number: " INV-01 " });
    await call("POST", path, { kind: "Quote", number: "EST-01" });
    await call("POST", path, { kind: "Quote", number: "EST-02" });
    await call("POST", `/jobs/${job.id}/parts/move`, { from: "Needed", to: "Ordered", orderNumber: "PO-01" });
    await call("POST", `/jobs/${job.id}/transition`, { to: "Closed", reason: "Client declined" });
    const all = await call("POST", path, { kind: "Purchase order", number: "PO-02" });
    expect(all.map((n: any) => [n.kind, n.number, n.id !== null])).toEqual([["Quote", "EST-01", true], ["Quote", "EST-02", true], ["Invoice", "INV-01", true], ["Purchase order", "PO-01", false], ["Purchase order", "PO-02", true]]);

    expect((await raw("POST", path, { kind: "Quote", number: "EST-01" })).body).toEqual({ error: "already_there" });
    for (const [body, error] of [[{ kind: "Price", number: "1" }, "unknown_kind"], [{ kind: "Quote", number: " " }, "number_required"], [{ kind: "Quote", number: "x".repeat(61) }, "too_long"]] as const) expect((await raw("POST", path, body)).body).toEqual({ error });
    expect((await call("DELETE", `${path}/${all[0].id}`)).map((n: any) => n.number)).toEqual(["EST-02", "INV-01", "PO-01", "PO-02"]);
    const notes = (await call("GET", `/jobs/${job.id}/timeline`)).filter((e: any) => e.kind === "books").map((e: any) => e.note);
    expect(notes).toEqual(["Invoice number added: INV-01", "Quote number added: EST-01", "Quote number added: EST-02", "Purchase order number added: PO-02", "Quote number removed: EST-01"]);
  });
});
