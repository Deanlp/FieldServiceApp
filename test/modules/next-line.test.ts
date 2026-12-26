import { describe, expect, it } from "vitest";
import { dateInWords, dayInWords } from "../../src/domain/day";
import { nextLine, type NextFacts } from "../../src/domain/next-line";
import { countParts, type PartCounts } from "../../src/domain/part-status";

const TODAY = "2027-01-12"; // a Tuesday
const job: NextFacts = {
  status: "To book", waitsForFee: false, inWorkshop: false, visit: null, visited: false, parts: countParts([]),
  partner: null, reason: null, closedOn: null,
};
const parts = (counts: Partial<PartCounts>) => ({ parts: { ...countParts([]), ...counts } });
const tumi = (date: string) => ({ date, technician: "Tumi Technician" });

describe("what happens next", () => {
  it.each<[string, Partial<NextFacts>]>([
    ["Waiting for the assessment fee", { waitsForFee: true }],
    ["Book the first visit", {}],
    ["Book the return visit", { visited: true }],
    ["All parts are here, book the return visit", { visited: true, ...parts({ arrived: 2 }) }],
    ["Order the parts", { visited: true, ...parts({ needed: 1, arrived: 1 }) }],
    ["Today with Tumi Technician", { status: "In progress", visit: tumi("2027-01-12") }],
    ["Thursday 14 January with Tumi Technician", { status: "In progress", visit: tumi("2027-01-14") }],
    ["No report yet from Monday 11 January, Tumi Technician", { status: "In progress", visit: tumi("2027-01-11") }],
    ["Friday 15 January with Tumi Technician", { status: "In progress", inWorkshop: true, visit: tumi("2027-01-15") }],
    ["Repair in the workshop", { status: "In progress", inWorkshop: true }],
    ["No visit is planned", { status: "In progress" }],
    ["Check the report, then close", { status: "To check" }],
    ["Check the report, then quote", { status: "To check", ...parts({ needed: 1 }) }],
    ["The quote is with the client", { status: "Waiting for approval" }],
    ["The quote is with Milkwood Stores", { status: "Waiting for approval", partner: "Milkwood Stores" }],
    ["Order the parts", { status: "Waiting for parts", ...parts({ needed: 1, ordered: 1, arrived: 1 }) }],
    ["Order the parts", { status: "Waiting for parts", ...parts({ approved: 1, ordered: 1 }) }],
    ["List the parts", { status: "Waiting for parts" }],
    ["The parts are quoted", { status: "Waiting for parts", ...parts({ quoted: 1 }) }],
    ["The parts are ordered", { status: "Waiting for parts", ...parts({ ordered: 1 }) }],
    ["The parts are due Thursday 14 January", { status: "Waiting for parts", ...parts({ ordered: 1, expected: "2027-01-14" }) }],
    ["The parts are late, they were due Friday 18 December 2026", { status: "Waiting for parts", ...parts({ ordered: 1, expected: "2026-12-18" }) }],
    ["1 of 3 parts are here", { status: "Waiting for parts", ...parts({ ordered: 2, arrived: 1, expected: "2027-01-14" }) }],
    ["All parts are here", { status: "Waiting for parts", ...parts({ arrived: 3 }) }],
    ["Put it in the monthly SMEG claim", { status: "To submit to SMEG", reason: "Repaired" }],
    ["Repaired, closed Friday 8 January", { status: "Closed", reason: "Repaired", closedOn: "2027-01-08" }],
    ["Closed", { status: "Closed" }],
  ])("%s", (line, facts) => expect(nextLine({ ...job, ...facts }, TODAY)).toBe(line));

  it("names the year only when it is another one", () => {
    expect(dayInWords("2027-01-31", TODAY)).toBe("Sunday 31 January");
    expect(dayInWords("2028-02-29", TODAY)).toBe("Tuesday 29 February 2028");
    expect(dateInWords("2027-01-31", TODAY)).toBe("31 January");
  });
});
