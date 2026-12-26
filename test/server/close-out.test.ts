import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { Features } from "../../src/domain/features";
import { harness } from "../support/auth";

async function setup(features: Partial<Features> = {}) {
  const h = harness(features);
  const owner = await h.setupOwner();
  const call = (method: string, path: string, body?: unknown, cookie = owner) => h.call(method, path, body, cookie);
  const addTech = async (name: string) => {
    const user = (await call("POST", "/api/users", { name, email: `${name.toLowerCase()}@example.co.za`, role: "technician" })).body;
    return { user, cookie: await h.signIn(`${name.toLowerCase()}@example.co.za`) };
  };
  const customer = (await call("POST", "/api/contacts", { kind: "person", name: "Nandi Example", phones: ["082 123 4567"] })).body.contact;
  const job = (
    await call("POST", "/api/jobs", {
      customerId: customer.id,
      serviceAddress: { line: "14 Kettle Lane", suburb: "Milkwood" },
      warranty: false,
      feeBeforeVisit: false,
      appliance: { type: "Oven" },
      reportedFault: "Not heating",
    })
  ).body;
  const techOne = await addTech("TechOne");
  const techTwo = await addTech("TechTwo");
  const book = async (techId: string, date: string) => (await call("POST", `/api/jobs/${job.id}/visits`, { technicianId: techId, date })).body;
  const closeOut = (visit: { id: string }, body: Record<string, unknown> = {}, cookie = techOne.cookie) =>
    call("POST", `/api/my/visits/${visit.id}/close-out`, { result: "Finished", workNotes: "Replaced thermocouple, tested OK", ...body }, cookie);
  /** Status and labels, then how the Job would close. */
  const see = async () => {
    const { status, labels, closingReason } = (await call("GET", `/api/jobs/${job.id}`)).body;
    return [status, labels, closingReason];
  };
  const visits = async () => (await call("GET", `/api/jobs/${job.id}/visits`)).body as { id: string; date: string; status: string; technician: { name: string }; closeOut: Record<string, any> }[];
  const notes = async () => (await call("GET", `/api/jobs/${job.id}/timeline`)).body.map((e: { by: string; note: string | null }) => `${e.by}: ${e.note}`) as string[];
  /** A part that the Office ordered for the Job, and that is here. */
  const arrived = async (description: string, partNumber = "000111") => {
    const id = await listed(description, partNumber);
    await move(id, "Needed", "Arrived");
    return id;
  };
  const move = (id: string, from: string, to: string) => call("POST", `/api/jobs/${job.id}/parts/move`, { from, to, parts: [id] });
  /** A part that the Office put on the Job. */
  const listed = async (description: string, partNumber: string, quantity = 1) => (await call("POST", `/api/jobs/${job.id}/parts`, { partNumber, description, quantity })).body.at(-1).id as string;
  const partsNow = async (cookie = techOne.cookie) => (await call("GET", `/api/my/jobs/${job.id}`, undefined, cookie)).body.parts.map((p: any) => [p.description, p.state]);
  return { h, owner, call, techOne, techTwo, job, book, closeOut, see, visits, notes, arrived, listed, move, partsNow };
}

const element = { partNumber: "000111", description: "Element" };
const DAY = "2026-11-02";

describe("the report of a Visit", () => {
  it.each([
    ["Finished", {}, ["To check", [], "Repaired"]],
    ["Parts needed", { partsNeeded: [element] }, ["To check", [], null]],
    ["Taken to the workshop", {}, ["In progress", ["In the workshop"], null]],
    ["Nobody home", {}, ["To book", [], null]],
    ["Can't be repaired", {}, ["To check", [], "Can't be repaired"]],
  ])("%s moves the Job along, and is there for the Office to read", async (result, more, where) => {
    const { book, closeOut, techOne, see, visits, notes } = await setup();
    const visit = await book(techOne.user.id, DAY);

    const res = await closeOut(visit, { result, workNotes: "  Looked at the element  ", ...more });

    expect([res.status, res.body]).toEqual([200, { id: visit.id, status: "Done", result }]);
    expect(await see()).toEqual(where);
    expect(await visits()).toMatchObject([{ status: "Done", closeOut: { result, workNotes: "Looked at the element", partsUsed: [] } }]);
    expect((await notes()).slice(-2)).toEqual(["TechOne: TechOne sent the report of Mon 2 Nov", `TechOne: Visit report: ${result.toLowerCase()}`]);
  });

  it("Parts needed lists each part by its name, with its number when that is known", async () => {
    const { call, job, book, closeOut, techOne, visits } = await setup();
    const visit = await book(techOne.user.id, DAY);

    await closeOut(visit, { result: "Parts needed", partsNeeded: [{ partNumber: " 000222 ", description: " Oven door glass " }, { description: "Hinge" }] });

    expect((await visits())[0]!.closeOut.partsNeeded).toEqual([{ partNumber: "000222", description: "Oven door glass", quantity: 1 }, { partNumber: "", description: "Hinge", quantity: 1 }]);
    expect((await call("GET", `/api/jobs/${job.id}`)).body).toMatchObject({ partsNeeded: true, next: "Check the report, then quote" });
    expect((await call("GET", `/api/jobs/${job.id}/parts`)).body.map((p: any) => p.description)).toEqual(["Oven door glass", "Hinge"]);
  });

  it("Finished marks the parts that had arrived as fitted, and no others", async () => {
    const { book, closeOut, techOne, visits, arrived, listed, move, partsNow } = await setup();
    await arrived("Element");
    await move(await listed("Hinge", "000222", 2), "Needed", "Ordered");
    const visit = await book(techOne.user.id, DAY);
    expect(await partsNow()).toEqual([["Element", "Here"], ["Hinge", "Ordered"]]);

    await closeOut(visit);

    expect(await partsNow()).toEqual([["Element", "Fitted"], ["Hinge", "Ordered"]]);
    expect((await visits())[0]!.closeOut.partsUsed).toEqual([{ partNumber: "000111", description: "Element", quantity: 1 }]);
  });

  it("a wrong part is needed again, and nobody has to take it along", async () => {
    const { call, job, book, closeOut, techOne, visits, arrived, move, partsNow } = await setup();
    const wrong = await arrived("Element");
    await arrived("Seal", "000222");
    const visit = await book(techOne.user.id, DAY);
    expect((await call("GET", `/api/my/visits/${visit.id}`, undefined, techOne.cookie)).body.arrived.map((o: any) => [o.description, o.wrong])).toEqual([["Element", false], ["Seal", false]]);

    // The wrong part is enough: nothing else has to be listed. A part that isn't there any more is left out.
    expect((await closeOut(visit, { result: "Parts needed", wrongParts: [wrong, "gone"] })).status).toBe(200);

    expect((await visits())[0]!.closeOut.partsNeeded).toEqual([{ partNumber: "000111", description: "Element", quantity: 1, wrong: true }]);
    expect(await partsNow()).toEqual([["Element", "To order"], ["Seal", "Here"]]);
    expect((await call("GET", `/api/jobs/${job.id}/parts`)).body.map((p: any) => [p.description, p.status, p.wrong])).toEqual([["Element", "Needed", 1], ["Seal", "Arrived", 0]]);

    // The right one is ordered and arrives: the Job can be booked again, with that one.
    await call("PATCH", `/api/parts/${wrong}`, { partNumber: "000112" });
    await move(wrong, "Needed", "Ordered");
    expect((await call("GET", `/api/jobs/${job.id}`)).body).toMatchObject({ status: "Waiting for parts", next: "1 of 2 parts are here", partsIn: false });
    await move(wrong, "Ordered", "Arrived");
    expect((await call("GET", `/api/jobs/${job.id}`)).body).toMatchObject({ status: "To book", partsIn: true });
    const second = await book(techOne.user.id, "2026-11-09");
    expect((await call("GET", "/api/my/visits?date=2026-11-09", undefined, techOne.cookie)).body[0].takeAlong.map((p: any) => p.partNumber)).toEqual(["000112", "000222"]);
    await closeOut(second);
    expect(await partsNow()).toEqual([["Element", "Fitted"], ["Seal", "Fitted"]]);
  });

  it("saves the model and serial number on the Job in capitals, and only when they were sent", async () => {
    const { call, job, book, closeOut, techOne, notes } = await setup();
    const appliance = async () => (await call("GET", `/api/jobs/${job.id}`)).body.appliance;
    await closeOut(await book(techOne.user.id, DAY), { model: " ov-demo60 ", serialNumber: "sn-1" });
    expect(await appliance()).toMatchObject({ model: "OV-DEMO60", serialNumber: "SN-1" });
    expect(await notes()).toContain("TechOne: Model: not set → OV-DEMO60\nSerial number: not set → SN-1");

    await closeOut(await book(techOne.user.id, "2026-11-03"), { serialNumber: "sn-2" });
    expect(await appliance()).toMatchObject({ model: "OV-DEMO60", serialNumber: "SN-2" });
    const before = (await notes()).filter((n) => n.includes("Model")).length;
    await closeOut(await book(techOne.user.id, "2026-11-04"), { model: "OV-demo60" });
    expect((await notes()).filter((n) => n.includes("Model"))).toHaveLength(before);
  });

  it.each([
    ["no result", { result: undefined }, "result_required"],
    ["a result that isn't one", { result: "Repaired" }, "result_required"],
    ["no report", { workNotes: "  " }, "work_notes_required"],
    ["a report that is too long", { workNotes: "x".repeat(4001) }, "work_notes_too_long"],
    ["parts needed, and none listed", { result: "Parts needed", partsNeeded: [] }, "parts_required"],
    ["a part with no name", { result: "Parts needed", partsNeeded: [{ partNumber: "000111", description: " " }] }, "invalid_part"],
    ["a zero quantity", { result: "Parts needed", partsNeeded: [{ ...element, quantity: 0 }] }, "invalid_part"],
    ["a model that is too long", { model: "x".repeat(101) }, "too_long"],
    ["an id that isn't one", { id: "1; DROP TABLE visit" }, "invalid_report_id"],
  ])("refuses a report with %s, and leaves the Visit open", async (_n, body, error) => {
    const { call, book, closeOut, techOne, see } = await setup();
    const visit = await book(techOne.user.id, DAY);

    const res = await closeOut(visit, body);

    expect([res.status, res.body]).toEqual([400, { error }]);
    expect((await call("GET", `/api/my/visits/${visit.id}`, undefined, techOne.cookie)).body.status).toBe("Planned");
    expect(await see()).toEqual(["In progress", [], null]);
  });

  it("belongs to the Technician who has the Visit, and to nobody else, the Office included", async () => {
    const { book, closeOut, techOne, techTwo, owner } = await setup();
    const visit = await book(techOne.user.id, DAY);

    expect((await closeOut(visit, {}, techTwo.cookie)).status).toBe(404);
    expect((await closeOut(visit, {}, owner)).status).toBe(404);
  });
});

describe("a report that is sent again", () => {
  const id = "11111111-2222-4333-8444-555555555555";

  it("is saved once, and answers the same", async () => {
    const { call, book, closeOut, techOne, see, visits, notes, job } = await setup();
    const visit = await book(techOne.user.id, DAY);
    const report = { id, result: "Parts needed", partsNeeded: [element], model: "a1" };

    const first = await closeOut(visit, report);
    const before = [await visits(), await notes()];
    const second = await closeOut(visit, report);
    expect([second.status, second.body]).toEqual([200, first.body]);
    expect([await visits(), await notes()]).toEqual(before);

    // Also once the Office went on, and nothing goes back.
    await call("POST", `/api/jobs/${job.id}/step`, { step: "quoteSent" });
    expect((await closeOut(visit, report)).status).toBe(200);
    expect(await see()).toEqual(["Waiting for approval", [], null]);
  });

  it("is saved once when it is sent twice at the same moment", async () => {
    const { book, closeOut, techOne, see, visits, notes } = await setup();
    const visit = await book(techOne.user.id, DAY);
    const report = { id, result: "Parts needed", partsNeeded: [element, { description: "Hinge" }], model: "a1" };

    const both = await Promise.all([closeOut(visit, report), closeOut(visit, report)]);

    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect((await visits()).map((v) => v.closeOut.partsNeeded.length)).toEqual([2]);
    expect((await notes()).filter((n) => /sent the report|Model/.test(n))).toHaveLength(2);
    expect(await see()).toEqual(["To check", [], null]);
  });

  it("still moves the Job when the first try stopped halfway", async () => {
    const { book, closeOut, techOne, see } = await setup();
    const visit = await book(techOne.user.id, DAY);
    // As the database is left when the server stops between saving the report and moving the Job.
    await env.DB.prepare("UPDATE visit SET status = 'Done', result = 'Nobody home', work_notes = 'x', report_id = ?, job_moved = 0 WHERE id = ?").bind(id, visit.id).run();

    expect((await closeOut(visit, { id, result: "Nobody home" })).body).toEqual({ id: visit.id, status: "Done", result: "Nobody home" });
    expect(await see()).toEqual(["To book", [], null]);
    await closeOut(visit, { id, result: "Nobody home" });
    expect((await env.DB.prepare("SELECT job_moved FROM visit").first())).toEqual({ job_moved: 1 });
  });

  it("can't be found by somebody else who sends the same id", async () => {
    const { call, book, closeOut, techOne, techTwo, job } = await setup();
    await closeOut(await book(techOne.user.id, DAY), { id });
    const other = (await call("POST", `/api/jobs/${job.id}/visits`, { technicianId: techTwo.user.id, date: "2026-11-05" })).body;
    expect((await closeOut(other, { id }, techTwo.cookie)).body).toEqual({ error: "invalid_report_id" });
  });
});

describe("a report of a Visit that the Office changed meanwhile", () => {
  const LOOK = ["Look at the report"];

  it("is saved on the Visit after it was moved to another day, and the Office is asked to look", async () => {
    const { call, job, book, closeOut, techOne, see, visits } = await setup();
    const visit = await book(techOne.user.id, DAY);
    await call("PATCH", `/api/visits/${visit.id}`, { date: "2026-11-05" });

    expect((await closeOut(visit, { date: DAY })).body.id).toBe(visit.id);

    expect(await see()).toEqual(["To check", LOOK, "Repaired"]);
    expect(await visits()).toMatchObject([{ id: visit.id, date: "2026-11-05", status: "Done" }]);
    expect((await call("GET", `/api/jobs/${job.id}`)).body.lookAt).toBe("TechOne's report came in after the visit was moved from Mon 2 Nov to Thu 5 Nov.");
    expect((await call("GET", "/api/jobs")).body.jobs[0].labels).toEqual(LOOK);

    const looked = await call("POST", `/api/jobs/${job.id}/looked`);
    expect(looked.body).toMatchObject({ lookAt: null, labels: [], status: "To check" });
  });

  it("asks nothing of the Office when the phone knew the day", async () => {
    const { call, book, closeOut, techOne, see } = await setup();
    const visit = await book(techOne.user.id, DAY);
    await call("PATCH", `/api/visits/${visit.id}`, { date: "2026-11-05" });
    await closeOut(visit, { date: "2026-11-05" });
    expect(await see()).toEqual(["To check", [], "Repaired"]);
  });

  it("gets a Visit of its own after the Visit was taken off, and is still saved once", async () => {
    const { call, job, book, closeOut, techOne, techTwo, see, visits, notes } = await setup();
    const visit = await book(techOne.user.id, DAY);
    await call("DELETE", `/api/visits/${visit.id}`);
    expect(await see()).toEqual(["To book", [], null]);
    const report = { id: "11111111-2222-4333-8444-555555555555", date: DAY, result: "Parts needed", partsNeeded: [element] };

    const [first, second] = await Promise.all([closeOut(visit, report), closeOut(visit, report)]);
    const third = await closeOut(visit, report);

    expect([first.status, second.status, third.status]).toEqual([200, 200, 200]);
    expect(new Set([first.body.id, second.body.id, third.body.id]).size).toBe(1);
    expect(await see()).toEqual(["To check", LOOK, null]);
    expect(await visits()).toMatchObject([{ id: first.body.id, date: DAY, status: "Done", technician: { name: "TechOne" }, closeOut: { partsNeeded: [{ ...element, quantity: 1 }] } }]);
    expect((await call("GET", `/api/jobs/${job.id}`)).body.lookAt).toBe("TechOne's report of Mon 2 Nov came in after the visit was taken off. It is under Visits by itself.");
    expect((await notes()).filter((n) => n.includes("sent the report"))).toEqual(["TechOne: TechOne sent the report of Mon 2 Nov, after the visit was taken off"]);
    // It was never TechTwo's.
    expect((await closeOut(visit, {}, techTwo.cookie)).status).toBe(404);
  });

  it("leaves the Visit with whoever has it now", async () => {
    const { call, book, closeOut, techOne, techTwo, see, visits } = await setup();
    const visit = await book(techOne.user.id, DAY);
    await call("PATCH", `/api/visits/${visit.id}`, { technicianId: techTwo.user.id, date: "2026-11-05" });

    const res = await closeOut(visit, { result: "Nobody home" });

    expect(res.status).toBe(200);
    expect((await visits()).map((v) => [v.id === visit.id, v.date, v.technician.name, v.status])).toEqual([[false, DAY, "TechOne", "Done"], [true, "2026-11-05", "TechTwo", "Planned"]]);
    expect((await see())[1]).toEqual(LOOK);
    // TechTwo's own report goes on their own Visit.
    expect((await closeOut(visit, {}, techTwo.cookie)).body.id).toBe(visit.id);
    expect(await see()).toEqual(["To check", LOOK, "Repaired"]);
  });

  it("stands beside the one that the Office filled in, and doesn't move the Job back", async () => {
    const { call, job, book, closeOut, techOne, see, visits } = await setup();
    const visit = await book(techOne.user.id, DAY);
    await call("PUT", `/api/visits/${visit.id}/close-out`, { result: "Parts needed", workNotes: "By phone: needs an element", partsNeeded: [element] });
    await call("POST", `/api/jobs/${job.id}/step`, { step: "quoteSent" });

    expect((await closeOut(visit, { workNotes: "My own words" })).status).toBe(200);

    expect(await see()).toEqual(["Waiting for approval", LOOK, null]);
    expect((await visits()).map((v) => v.closeOut.workNotes)).toEqual(["By phone: needs an element", "My own words"]);
  });
});

describe("the Office and a report", () => {
  it("fills one in for the Technician, who then reads it", async () => {
    const { call, book, techOne, see, visits, notes } = await setup();
    const visit = await book(techOne.user.id, DAY);

    const res = await call("PUT", `/api/visits/${visit.id}/close-out`, { result: "Can't be repaired", workNotes: "The tub is cracked", model: "wm-1" });

    expect([res.status, res.body.status]).toEqual([200, "Done"]);
    expect(await see()).toEqual(["To check", [], "Can't be repaired"]);
    expect((await visits())[0]!.closeOut).toMatchObject({ result: "Can't be repaired", workNotes: "The tub is cracked" });
    expect(await notes()).toContain("Owner: The office filled in TechOne's report of Mon 2 Nov");
    expect((await call("GET", `/api/my/visits/${visit.id}`, undefined, techOne.cookie)).body).toMatchObject({ status: "Done", workNotes: "The tub is cracked", appliance: { model: "WM-1" } });
  });

  it("corrects one, with what it was in the history, and the Job follows", async () => {
    const { call, book, closeOut, techOne, see, visits, notes, arrived, partsNow } = await setup();
    const order = await arrived("Element");
    const visit = await book(techOne.user.id, DAY);
    await closeOut(visit, { workNotes: "Fitted it" });
    expect(await partsNow()).toEqual([["Element", "Fitted"]]);

    await call("PUT", `/api/visits/${visit.id}/close-out`, { result: "Parts needed", workNotes: "It didn't fit", partsNeeded: [{ description: "Hinge" }], wrongParts: [order] });

    expect(await see()).toEqual(["To check", [], null]);
    expect((await visits())[0]!.closeOut).toMatchObject({ result: "Parts needed", partsUsed: [], partsNeeded: [{ description: "Hinge" }, { description: "Element", wrong: true }] });
    expect(await partsNow()).toEqual([["Element", "To order"], ["Hinge", "To order"]]);
    expect((await notes()).slice(-2)).toEqual([
      "Owner: TechOne's report of Mon 2 Nov was corrected\nResult: Finished → Parts needed\nReport: Fitted it → It didn't fit\nParts needed: none → 1 × Hinge; Element was the wrong part",
      "Owner: Visit report corrected: parts needed",
    ]);

    // And back again.
    await call("PUT", `/api/visits/${visit.id}/close-out`, { result: "Finished", workNotes: "It didn't fit" });
    expect(await see()).toEqual(["To check", [], "Repaired"]);
    expect(await partsNow()).toEqual([["Element", "Fitted"]]);
  });

  it("corrects only the words without a word about the result", async () => {
    const { call, book, closeOut, techOne, notes } = await setup();
    const visit = await book(techOne.user.id, DAY);
    await closeOut(visit, { workNotes: "Fited it" });
    const before = (await notes()).length;
    const save = (workNotes: string) => call("PUT", `/api/visits/${visit.id}/close-out`, { result: "Finished", workNotes });
    await save("Fitted it");
    await save("Fitted it");
    expect((await notes()).slice(before)).toEqual(["Owner: TechOne's report of Mon 2 Nov was corrected\nReport: Fited it → Fitted it"]);
  });

  it("doesn't move a Job that somebody went on with, and keeps a part that is ordered", async () => {
    const { call, job, book, closeOut, move, techOne, see, visits } = await setup();
    const visit = await book(techOne.user.id, DAY);
    await closeOut(visit, { result: "Parts needed", partsNeeded: [element, { description: "Hinge" }] });
    await move((await call("GET", `/api/jobs/${job.id}/parts`)).body[0].id, "Needed", "Ordered");
    await call("POST", `/api/jobs/${job.id}/transition`, { to: "Waiting for parts" });
    expect((await call("GET", `/api/visits/${visit.id}/close-out`)).body.partsNeeded.map((p: any) => [p.description, p.settled])).toEqual([["Element", true], ["Hinge", false]]);

    expect((await call("PUT", `/api/visits/${visit.id}/close-out`, { result: "Finished", workNotes: "Done after all" })).status).toBe(200);
    expect((await see())[0]).toBe("Waiting for parts");
    expect((await visits())[0]!.closeOut.partsNeeded.map((p: any) => p.description)).toEqual(["Element"]);
    // With an ordered part on it, "Parts needed" needs no other.
    expect((await call("PUT", `/api/visits/${visit.id}/close-out`, { result: "Parts needed", workNotes: "No" })).status).toBe(200);
  });

  it("leaves the Job alone when an older report is corrected", async () => {
    const { call, book, closeOut, techOne, see } = await setup();
    const first = await book(techOne.user.id, DAY);
    await closeOut(first, { result: "Nobody home" });
    await closeOut(await book(techOne.user.id, "2026-11-03"), { result: "Nobody home" });
    await call("PUT", `/api/visits/${first.id}/close-out`, { result: "Finished", workNotes: "x" });
    expect(await see()).toEqual(["To book", [], null]);
  });

  it("is refused to a Technician, on a closed Job, and with something missing", async () => {
    const { call, job, book, techOne } = await setup();
    const visit = await book(techOne.user.id, DAY);
    const put = (body: object, cookie?: string) => call("PUT", `/api/visits/${visit.id}/close-out`, body, cookie);
    expect((await put({ result: "Finished", workNotes: "x" }, techOne.cookie)).status).toBe(403);
    expect((await put({ workNotes: "x" })).body).toEqual({ error: "result_required" });
    expect((await call("PUT", "/api/visits/missing/close-out", {})).status).toBe(404);
    await call("POST", `/api/jobs/${job.id}/transition`, { to: "Closed", reason: "Cancelled" });
    expect((await put({ result: "Finished", workNotes: "x" })).body).toEqual({ error: "job_not_open" });
  });

  it("can't move or take off a Visit that is done", async () => {
    const { call, book, closeOut, techOne } = await setup();
    const visit = await book(techOne.user.id, DAY);
    await closeOut(visit);
    expect((await call("PATCH", `/api/visits/${visit.id}`, { date: "2026-11-03" })).body.error).toBe("visit_not_editable");
    expect((await call("POST", `/api/visits/${visit.id}/move`, { to: "later" })).body.error).toBe("visit_not_editable");
    expect((await call("DELETE", `/api/visits/${visit.id}`)).body.error).toBe("visit_not_editable");
  });
});

describe("history for the next Visit", () => {
  it("shows earlier notes and parts to the next Technician, and still no prices or billing details", async () => {
    const { call, job, book, closeOut, techOne, techTwo } = await setup();
    const first = await book(techOne.user.id, "2026-11-02");
    await closeOut(first, {
      result: "Parts needed",
      workNotes: "Assessed: door glass cracked",
      partsNeeded: [{ partNumber: "NEW-123", description: "Oven door glass", quantity: 1 }],
    });
    await book(techTwo.user.id, "2026-11-09");

    const { visits } = (await call("GET", `/api/my/jobs/${job.id}`, undefined, techTwo.cookie)).body;

    expect(visits.slice(1)).toEqual([
      {
        id: first.id,
        date: "2026-11-02",
        status: "Done",
        technicianName: "TechOne",
        mine: false,
        result: "Parts needed",
        workNotes: "Assessed: door glass cracked",
        partsUsed: [],
        partsNeeded: [{ partNumber: "NEW-123", description: "Oven door glass", quantity: 1 }],
      },
    ]);
  });
});
