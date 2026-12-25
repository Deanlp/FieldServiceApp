import { describe, expect, it } from "vitest";
import { copiedJob, copiedVisit, STAGES } from "../../src/domain/bigin-job";
import { CLOSING_REASONS, JOB_STATUSES } from "../../src/domain/job-lifecycle";

const job = (fields: object) => copiedJob({ id: "1", ...fields });
const visit = (fields: object) => copiedVisit({ id: "1", ...fields });

describe("a job from Bigin", () => {
  it("knows a stage by what the screen shows and by the older value underneath", () => {
    const older = {
      "Today": "Doing", "Appointment Booked": "Ready for scheduling", "Qualification": "Waiting for pricing", "Needs Analysis": "In the workshop", "Invoiced": "To Be Invoiced",
      "Closed Won": "Closed Job Complete", "Closed Lost": "Closed declined assessment", "Quote Declined / Expired": "Quote Declined / Expired after assessment",
    };
    for (const [stored, shown] of Object.entries(older)) expect([job({ Stage: stored }).stage, job({ Stage: shown }).stage]).toEqual([shown, shown]);
    expect(job({ Stage: "Something new" }).stage).toBe("Something new");
    expect(job({}).stage).toBe("");
  });

  it("has a status here for each of the 13 stages, and a reason for each that closes it", () => {
    expect(Object.keys(STAGES)).toHaveLength(13);
    for (const s of Object.values(STAGES)) {
      expect(s.status === "Doing" || JOB_STATUSES.includes(s.status)).toBe(true);
      expect(s.status === "Closed" ? CLOSING_REASONS.includes(s.reason!) : s.reason === undefined).toBe(true);
    }
  });

  it.each([["AR1234", 1234], ["ar 01234", 1234], [" AR7 ", 7], ["1234", null], ["AR", null], ["AR0", null], ["AR12-1", null], [null, null], [undefined, null]])("reads the number of %j", (text, number) => {
    expect(job({ Job_Number: text }).number).toBe(number);
  });

  it("takes no partner for a job that came direct", () => {
    for (const Client of ["Word of Mouth", "word of mouth", "-None-", "", null]) expect(job({ Client }).partner).toBe("");
    expect(job({ Client: " SMEG " }).partner).toBe("SMEG");
  });

  it("tidies the appliance, and always has a problem to show", () => {
    expect(job({ Type: "Existing Business", Make: " Smeg ", Model: "ov-1", Serial_Number: "sn 2", Warranty: true })).toMatchObject({ type: "Washing Machine", make: "Smeg", model: "OV-1", serial: "SN 2", warranty: true });
    expect(job({ Type: "-None-" }).type).toBe("");
    expect(job({ Description: "Cold\nSince Monday", Deal_Name: "A name" }).problem).toBe("Cold\nSince Monday");
    expect(job({ Deal_Name: "A name" }).problem).toBe("A name");
    expect(job({}).problem).toBe("Nothing written in Bigin");
  });
});

describe("a visit from Bigin", () => {
  it("keeps the day in Cape Town and drops the time", () => {
    expect(visit({ Start_DateTime: "2026-11-02T23:30:00+02:00" }).date).toBe("2026-11-02");
    expect(visit({ Start_DateTime: "2026-11-02T23:30:00Z" }).date).toBe("2026-11-03");
    expect(visit({ Start_DateTime: "2026-11-02" }).date).toBe("2026-11-02");
    expect(visit({ Start_DateTime: null }).date).toBeNull();
  });

  it("is done once somebody saved a result or a report, and puts all of it in the notes", () => {
    expect(visit({ Repair_Status: "-None-" })).toMatchObject({ done: false, notes: null });
    expect(visit({ Repair_Status: "Repair Complete" })).toMatchObject({ done: true, notes: "Result in Bigin: Job Complete" });
    expect(visit({ ServiceREport: "Fitted a seal.", Error_Codes: "E4", Required_Parts: "Hinge", Repair_Status: "Parts needed" }).notes).toBe(
      "Fitted a seal.\nError codes: E4\nParts needed: Hinge\nResult in Bigin: Assessed - Parts needed",
    );
  });

  it("knows its job and who goes", () => {
    expect(visit({ Related_To: { id: "9", name: "x" }, Owner: { id: "3", name: "Tumi", email: "Tumi@Example.co.za" } })).toMatchObject({ jobBiginId: "9", owner: { name: "Tumi", email: "tumi@example.co.za" } });
    expect(visit({})).toMatchObject({ jobBiginId: null, owner: { name: "Nobody", email: "" } });
  });
});
