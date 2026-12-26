import { describe, expect, it } from "vitest";
import { clientMessage, greetingName, recipients, suggestedMessage, type MessageJob, type MessageSettings } from "../../src/domain/client-messages";
import { MESSAGE_KINDS, type MessageKey } from "../../src/domain/message-wording";

const TODAY = "2027-01-11"; // a Monday
const nandi = { id: "n", name: "Nandi Example", isCompany: false };
const agent = { id: "a", name: "Mrs Placeholder", isCompany: false };

const job: MessageJob = {
  number: 9010, status: "To book", applianceType: "Washing machine", partner: "Milkwood Stores", clientPays: true, atAddress: nandi, billing: agent,
  planned: [{ date: "2027-01-12", technician: "Tumi" }], visited: true, report: "Fitted a new drum seal and tested it.",
  partsNeeded: false, toOrder: false, parts: [{ arrived: false, expected: "2027-01-20" }], reason: null,
};
const settings: MessageSettings = {
  messageName: "Demo Repairs", fee: "R123", coverPeriod: "10 days",
  wording: Object.fromEntries(MESSAGE_KINDS.map((m) => [m.key, m.text])) as MessageSettings["wording"],
};
const write = (key: MessageKey, more: Partial<MessageJob> = {}, set: Partial<MessageSettings> = {}, to?: "atAddress" | "billing") =>
  clientMessage(key, { ...job, ...more }, { ...settings, ...set }, TODAY, to);

/** Every text as the client reads it, when everything is known. */
const TEXTS: Record<MessageKey, string> = {
  "received-client": "Hi Mrs Placeholder, we have your washing machine repair on our system. Your job number is AR9010. The assessment fee is R123. The quote with our payment details is in your email. Once it's paid, we'll book your visit.",
  "received-partner": "Hi Nandi, we have your washing machine repair from Milkwood Stores on our system. Your job number is AR9010. There's nothing for you to pay for the visit. We'll message you with the day.",
  booked: "Hi Nandi, your visit for the washing machine is booked for Tuesday 12 January. Tumi will be coming. We don't work with exact times, but we'll message you when we're on the way. Will someone be home?",
  "on-the-way": "Hi Nandi, it's Tumi from Demo Repairs. I'm on my way to you now for the washing machine.",
  quote: "Hi Mrs Placeholder, we've checked your washing machine and your quote is in your email. Job number AR9010. Reply YES if you'd like us to go ahead. We order the parts once the quote is paid.",
  "parts-ordered": "Hi Nandi, the parts for your washing machine are ordered. We expect them around 20 January. We'll message you as soon as they arrive.",
  "parts-delayed": "Hi Nandi, the parts for your washing machine are taking longer than we hoped. The new date is around 20 January. Sorry about the wait.",
  "parts-arrived": "Hi Nandi, good news, the parts for your washing machine are here. We'd like to come back and finish the job. Which days suit you this week?",
  finished: "Hi Nandi, your washing machine is done. Here's what we did: Fitted a new drum seal and tested it. Our workmanship is covered for 10 days. If anything seems wrong, reply here with AR9010.",
};

describe("the nine texts", () => {
  it.each(Object.entries(TEXTS) as [MessageKey, string][])("%s", (key, text) => {
    expect(write(key)).toBe(`${text}\n\nDemo Repairs`);
  });

  it("follow the wording in the settings", () => {
    expect(write("booked", {}, { wording: { ...settings.wording, booked: "Hello [name].\n\n[technician] comes on [day]" } })).toBe("Hello Nandi.\n\nTumi comes on Tuesday 12 January\n\nDemo Repairs");
  });
});

describe("what isn't known", () => {
  it.each<[string, MessageKey, Partial<MessageJob>, Partial<MessageSettings>]>([
    ["name", "booked", { atAddress: { ...nandi, name: "  " } }, {}],
    ["fee", "received-client", {}, { fee: null }],
    ["partner", "received-partner", { partner: null }, {}],
    ["day", "booked", { planned: [] }, {}],
    ["technician", "booked", { planned: [] }, {}],
    ["technician", "on-the-way", { planned: [{ date: TODAY, technician: "" }] }, {}],
    ["business", "on-the-way", {}, { messageName: "" }],
    ["date", "parts-ordered", { parts: [] }, {}],
    ["date", "parts-delayed", { parts: [{ arrived: false, expected: null }] }, {}],
    ["short report", "finished", { report: null }, {}],
    ["short report", "finished", { report: " \n " }, {}],
  ])("[%s] stays in %s for the sender to fill in", (field, key, more, set) => {
    const text = write(key, more, set);
    expect(text).toContain(`[${field}]`);
    expect(text).not.toMatch(/undefined|null| {2}| [,.]/);
  });

  it("leaves out the sentence about the cover period until the owner has filled it in", () => {
    for (const coverPeriod of [null, " "])
      expect(write("finished", {}, { coverPeriod })).toBe(
        "Hi Nandi, your washing machine is done. Here's what we did: Fitted a new drum seal and tested it. If anything seems wrong, reply here with AR9010.\n\nDemo Repairs",
      );
    const own = { ...settings.wording, finished: "All done, [name]!\nYou are covered for [cover period].\nBye" };
    expect(write("finished", {}, { coverPeriod: null, wording: own })).toBe("All done, Nandi!\n\nBye\n\nDemo Repairs");
  });
});

describe("days and dates", () => {
  it("a visit that has passed isn't booked any more, and the next one is", () => {
    const planned = [{ date: "2027-01-08", technician: "Themba" }, { date: "2027-01-14", technician: "Tumi" }];
    expect(write("booked", { planned })).toContain("booked for Thursday 14 January. Tumi will");
    expect(write("booked", { planned: planned.slice(0, 1) })).toContain("booked for [day]. [technician] will");
  });

  it("parts are expected when the last of them should be here", () => {
    const part = (expected: string | null, arrived = false) => ({ expected, arrived });
    expect(write("parts-ordered", { parts: [part("2027-01-20"), part("2027-02-03"), part("2027-03-01", true)] })).toContain("around 3 February.");
    expect(write("parts-ordered", { parts: [part("2027-01-20"), part(null)] })).toContain("around [date].");
    expect(write("parts-delayed", { parts: [part("2027-01-10")] })).toContain("around [date]."); // it has passed, so there is no new date yet
  });
});

describe("the words that are filled in", () => {
  it.each([["Oven", "oven"], ["Electric oven / hob", "electric oven/hob"], ["Fridge / freezer", "fridge/freezer"], ["Other", "appliance"], ["", "appliance"]])("%s reads %s", (applianceType, words) => {
    expect(write("on-the-way", { applianceType })).toContain(`now for the ${words}.`);
  });

  it("a report keeps its own end, its lines and its brackets", () => {
    const said = (report: string) => write("finished", { report }, { coverPeriod: null });
    expect(said("Works again")).toContain("what we did: Works again. If");
    expect(said("Works again!")).toContain("what we did: Works again! If");
    expect(said("New seal [name]\nCost $& $1.")).toContain("what we did: New seal [name]\nCost $& $1. If");
  });
});

describe("who it goes to", () => {
  it("the billing contact for the fee and the quote, and otherwise the person at the address", () => {
    expect(Object.fromEntries(MESSAGE_KINDS.map((m) => [m.key, recipients(m.key, job)]))).toEqual({
      "received-client": ["billing"], "received-partner": ["atAddress"], booked: ["atAddress"], "on-the-way": ["atAddress"], quote: ["billing"],
      "parts-ordered": ["atAddress"], "parts-delayed": ["atAddress"], "parts-arrived": ["atAddress"], finished: ["atAddress", "billing"],
    });
  });

  it("one person in both roles gets it once", () => {
    for (const m of MESSAGE_KINDS) expect(recipients(m.key, { atAddress: nandi, billing: nandi })).toHaveLength(1);
  });

  it("the sender can choose the other person, who is greeted by name", () => {
    expect(write("finished", {}, {}, "billing")).toMatch(/^Hi Mrs Placeholder, your washing machine is done/);
    expect(write("quote", {}, {}, "atAddress")).toMatch(/^Hi Nandi, we've checked/);
  });

  it.each<[string, boolean, string | null]>([
    ["Nandi Example", false, "Nandi"], [" Nandi   Example ", false, "Nandi"], ["Nandi", false, "Nandi"], ["Anne-Marie Example", false, "Anne-Marie"], ["Jo Example", false, "Jo"], ["Élise Example", false, "Élise"],
    ["Mrs Example", false, "Mrs Example"], ["Mr. Example", false, "Mr. Example"], ["DR Example", false, "DR Example"], ["Mev Voorbeeld", false, "Mev Voorbeeld"],
    ["Drew Example", false, "Drew"], ["Missy Example", false, "Missy"],
    ["J Example", false, "J Example"], ["J.P. Example", false, "J.P. Example"], ["Van der Voorbeeld", false, "Van der Voorbeeld"], ["Example, Nandi", false, "Nandi"],
    ["Milkwood Rentals", true, "Milkwood Rentals"], ["  ", false, null],
  ])("%j is greeted as %3$j", (name, isCompany, greeting) => {
    expect(greetingName({ name, isCompany })).toBe(greeting);
  });
});

describe("the message that is suggested", () => {
  const base: Partial<MessageJob> = { visited: false, planned: [], parts: [] };
  const here = { arrived: true, expected: "2027-01-08" };
  const due = { arrived: false, expected: "2027-01-20" };
  const late = { arrived: false, expected: "2027-01-08" };
  it.each<[MessageKey | null, string, Partial<MessageJob>]>([
    ["received-client", "a new job, the client pays", {}],
    ["received-partner", "a new job, a partner pays", { clientPays: false }],
    ["parts-arrived", "the parts are here", { visited: true, parts: [here] }],
    [null, "somebody has been there, and there are no parts", { visited: true }],
    ["booked", "a visit is planned", { status: "In progress", planned: [{ date: TODAY, technician: "Tumi" }] }],
    [null, "it is in the workshop", { status: "In progress", visited: true }],
    ["quote", "the technician needs parts", { status: "To check", partsNeeded: true }],
    ["finished", "it was repaired", { status: "To check", reason: "Repaired" }],
    [null, "it can't be repaired", { status: "To check", reason: "Can't be repaired" }],
    ["quote", "the quote is out", { status: "Waiting for approval" }],
    ["parts-ordered", "parts are on their way", { status: "Waiting for parts", parts: [here, due] }],
    ["parts-ordered", "nobody knows when they come", { status: "Waiting for parts", parts: [{ arrived: false, expected: null }] }],
    ["parts-delayed", "a part is late", { status: "Waiting for parts", parts: [due, late] }],
    [null, "nothing is ordered yet", { status: "Waiting for parts", partsNeeded: true }],
    [null, "one part is here and another isn't ordered yet", { status: "Waiting for parts", partsNeeded: true, parts: [here] }],
    [null, "one part is here and another is only quoted", { status: "Waiting for parts", toOrder: true, parts: [here] }],
    ["parts-arrived", "every part is here", { status: "Waiting for parts", parts: [here] }],
    ["finished", "it waits for the claim", { status: "To submit to SMEG", reason: "Repaired" }],
    ["finished", "it is closed", { status: "Closed", reason: "Repaired" }],
    [null, "the client said no", { status: "Closed", reason: "Client declined" }],
  ])("%s: %s", (key, _, more) => {
    expect(suggestedMessage({ ...job, ...base, ...more }, TODAY)).toBe(key);
  });
});
