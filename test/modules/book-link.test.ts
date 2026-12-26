import { describe, expect, it } from "vitest";
import { jobNumbersIn, linkOf, type BookDocument } from "../../src/domain/book-link";

const jobs = [{ id: "j1", number: 501, biginId: "b1" }, { id: "j2", number: 502, biginId: "b2" }, { id: "j3", number: 90001, biginId: null }];
const link = (more: Partial<BookDocument>) =>
  linkOf({ id: "z1", kind: "Quote", number: "EST-000001", date: null, status: "sent", reference: "", extra: [], biginJobId: null, ...more }, (id) => jobs.find((j) => j.biginId === id), (n) => jobs.find((j) => j.number === n));

describe("the job numbers in a text", () => {
  it.each<[string, number[]]>([
    ["AR501", [501]], ["ar 501", [501]], ["AR-0501 oven", [501]], ["Job ref: AR501, AR501", [501]], ["AR501 / AR502", [501, 502]], ["AR#501.", [501]],
    ["501", []], ["CAR501", []], ["AR", []], ["AR0", []], ["PO-000501", []], ["", []],
  ])("%j has %j", (text, numbers) => {
    expect(jobNumbersIn([text])).toEqual(numbers);
  });
});

describe("the job of a document in Zoho Books", () => {
  it("is the one of its link to Bigin, also when it names that job", () => {
    expect(link({ biginJobId: "b1" })).toEqual({ job: jobs[0], by: "bigin" });
    expect(link({ biginJobId: "b1", reference: "AR501" })).toEqual({ job: jobs[0], by: "bigin" });
  });

  it("is the one that it names, when it has no link", () => {
    expect(link({ reference: "AR502" })).toEqual({ job: jobs[1], by: "number" });
    expect(link({ kind: "Purchase order", biginJobId: undefined, extra: ["000104", "ar 90001"] })).toEqual({ job: jobs[2], by: "number" });
  });

  it.each<[string, Partial<BookDocument>, string, string]>([
    ["the link and the number disagree", { biginJobId: "b1", reference: "AR502" }, "differs", "Linked to AR501 in Bigin, but it names AR502"],
    ["it also names another job", { biginJobId: "b1", reference: "AR501 AR502" }, "differs", "Linked to AR501 in Bigin, but it names AR501 and AR502"],
    ["the number isn't a job here, but the link is", { biginJobId: "b1", reference: "AR777" }, "differs", "Linked to AR501 in Bigin, but it names AR777"],
    ["another job in Bigin had the same number", { biginJobId: "b9", reference: "AR501" }, "differs", "Linked to a job in Bigin that isn't here, but it names AR501"],
    ["the job of its link isn't here", { biginJobId: "b9" }, "not_here", "Its job in Bigin isn't here"],
    ["neither is here", { biginJobId: "b9", reference: "AR777" }, "not_here", "Its job in Bigin isn't here. It names AR777"],
    ["the job that it names isn't here", { reference: "AR777" }, "not_here", "There is no AR777 here"],
    ["it names two jobs", { reference: "AR501 and AR502" }, "several", "It names AR501 and AR502"],
    ["the reference and the extra field name different ones", { kind: "Purchase order", reference: "AR501", extra: ["AR502"] }, "several", "It names AR501 and AR502"],
    ["there is nothing on it", {}, "says_nothing", ""],
    ["there is something else on it", { reference: "000104" }, "says_nothing", "Its reference is 000104"],
    ["it is void", { biginJobId: "b1", status: "void" }, "void", "void in Zoho Books"],
    ["it is cancelled", { kind: "Purchase order", extra: ["AR501"], status: "cancelled" }, "void", "cancelled in Zoho Books"],
  ])("is nobody's when %s", (_, more, why, detail) => {
    expect(link(more)).toEqual({ job: null, why, detail });
  });
});
