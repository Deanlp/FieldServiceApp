import { describe, expect, it } from "vitest";
import { namesInZip, personInWords, type PersonFile } from "../../src/domain/person-file";
import { zip } from "../../src/domain/zip";

const AT = Date.parse("2026-11-02T08:15:00Z");
const JOB: PersonFile["jobs"][number] = {
  id: "j1", number: 9010, status: "Closed", createdAt: AT, closedOn: "2026-11-03", reason: "Repaired", address: "14 Kettle Lane, Milkwood", gateCode: null, isAtAddress: true, pays: false,
  appliance: "Oven, SMEG, OV-DEMO75", serialNumber: "0000604", purchaseDate: null, problem: "Cold\nsince Monday", partner: "SMEG 000111", reference: null, report: null,
  visits: [{ date: "2026-11-02", done: true, result: "Finished", report: "New element" }, { date: "2026-11-05", done: false, result: null, report: null }],
  parts: [{ what: "Element, 000222", quantity: 1, status: "Fitted" }], books: [{ kind: "Invoice", number: "INV-000" }], history: [{ at: AT, note: "Gate code added" }],
  photos: [{ id: "p1", kind: "plate", at: AT, type: "image/png" }, { id: "p2", kind: null, at: AT, type: "image/jpeg" }], files: [{ id: "f1", name: "../quote (old).pdf" }],
};
const FILE: PersonFile = {
  person: { name: "Nandi Example", phones: ["+27825550101"], email: null, addresses: [{ line: "14 Kettle Lane", suburb: "Milkwood" }], notes: null, company: null },
  changes: [{ at: AT, note: "Added" }], messages: [{ number: 9010, at: AT, phone: "+27825550101", text: "Hi\nSee you" }], jobs: [JOB], inBackup: false,
};

describe("everything about one person, in words", () => {
  it("says all there is, and leaves out what isn't known", () => {
    expect(personInWords(FILE, "2026-11-04").split("\r\n")).toEqual([
      "Everything the app has about Nandi Example", "Made on 2026-11-04", "", "Name: Nandi Example", "Phone: 082 555 0101", "Address: 14 Kettle Lane, Milkwood",
      "", "What changed in these details", "- 2026-11-02 10:15: Added",
      "", "Messages that were opened in WhatsApp", "- 2026-11-02 10:15, about AR9010, to 082 555 0101:", "    Hi", "    See you",
      "", "", "Job AR9010", "Status: Closed, Repaired", "Made on: 2026-11-02", "Closed on: 2026-11-03", "Part in this job: contact at the address", "Address: 14 Kettle Lane, Milkwood",
      "Appliance: Oven, SMEG, OV-DEMO75", "Serial number: 0000604", "Problem: Cold", "    since Monday", "Partner: SMEG 000111",
      "", "Visits", "- 2026-11-02: Finished. New element", "- 2026-11-05: Planned", "", "Parts", "- 1 x Element, 000222, fitted", "", "In Zoho Books", "- Invoice INV-000",
      "", "Photos and files", "- AR9010/photo 1.png: Rating plate, 2026-11-02", "- AR9010/photo 2.jpg: a photo, 2026-11-02", "- AR9010/file 1 .._quote _old_.pdf",
      "", "History", "- 2026-11-02 10:15: Gate code added", "",
    ]);
    expect(personInWords({ ...FILE, jobs: [] }, "2026-11-04")).toContain("No jobs.");
  });

  it("gives each photo and file a name of its own, that can't leave its folder", () => {
    expect(namesInZip(JOB)).toEqual({ p1: "AR9010/photo 1.png", p2: "AR9010/photo 2.jpg", f1: "AR9010/file 1 .._quote _old_.pdf" });
  });

  it("the zip holds the bytes as they are", () => {
    const bytes = Uint8Array.from([0, 255, 13, 10, 7]);
    const file = Buffer.from(zip({ "AR9010/photo 1.png": bytes, "details.txt": new Uint8Array() }));
    expect(file.readUInt32LE(0)).toBe(0x04034b50);
    expect(file.readUInt32LE(18)).toBe(5);
    expect([...file.subarray(30 + 18, 30 + 18 + 5)]).toEqual([...bytes]);
    expect(file.readUInt16LE(file.length - 12)).toBe(2);
  });
});
