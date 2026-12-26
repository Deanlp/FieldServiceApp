import { describe, expect, it } from "vitest";
import { applyEvent, CLOSING_REASONS, JOB_STATUSES, jobLabels, VISIT_RESULTS, type JobEvent, type JobState, type JobStatus } from "../../src/domain/job-lifecycle";

const job = (status: JobStatus, more: Partial<JobState> = {}): JobState => ({
  status, joinsClaim: false, feeBeforeVisit: false, feePaid: false, inWorkshop: false, visitPlanned: false, reason: null, ...more,
});
/** Where an event takes a Job, or the reason it is refused. */
const after = (from: JobState, event: JobEvent) => {
  const res = applyEvent(from, event);
  return res.ok ? res.job.status : res.error;
};
const NO = "move_not_allowed";

describe("what moves a Job (ADR 0011)", () => {
  // One row per event; one column per status, in the order of JOB_STATUSES.
  const STAYS = "=";
  const table: [string, JobEvent, Partial<JobState>, string[]][] = [
    //                                                                                     To book, In progress, To check, Waiting for approval, Waiting for parts, To submit to SMEG, Closed
    ["the fee is paid", { type: "feePaid" }, {}, ["=", "=", "=", "=", "=", "=", NO]],
    ["the fee isn't paid after all", { type: "feeNotPaid" }, { feePaid: true }, ["=", "=", "=", "=", "=", "=", NO]],
    ["a Visit is booked", { type: "visitBooked" }, {}, ["In progress", "=", "In progress", "In progress", "In progress", "In progress", NO]],
    ["the last planned Visit is taken off its day", { type: "visitTakenOff" }, {}, ["=", "To book", "=", "=", "=", "=", "="]],
    ["it is taken off, in the workshop", { type: "visitTakenOff" }, { inWorkshop: true }, ["=", "=", "=", "=", "=", "=", "="]],
    ["it is taken off, with another one planned", { type: "visitTakenOff" }, { visitPlanned: true }, ["=", "=", "=", "=", "=", "=", "="]],
    ["a report: finished", { type: "visitSaved", result: "Finished" }, {}, ["To check", "To check", "=", "To check", "To check", "To check", "="]],
    ["a report: parts needed", { type: "visitSaved", result: "Parts needed" }, {}, ["To check", "To check", "=", "To check", "To check", "To check", "="]],
    ["a report: can't be repaired", { type: "visitSaved", result: "Can't be repaired" }, {}, ["To check", "To check", "=", "To check", "To check", "To check", "="]],
    ["a report: nobody home", { type: "visitSaved", result: "Nobody home" }, {}, ["=", "To book", "To book", "To book", "To book", "To book", "="]],
    ["a report: taken to the workshop", { type: "visitSaved", result: "Taken to the workshop" }, {}, ["In progress", "=", "In progress", "In progress", "In progress", "In progress", "="]],
    ["the appliance goes to the workshop", { type: "takenToWorkshop" }, {}, ["In progress", "=", "In progress", "=", "=", NO, NO]],
    ["the workshop repair is done", { type: "workshopDone" }, { inWorkshop: true }, ["=", "To book", "=", "=", "=", "=", NO]],
    ["the workshop repair is done, and bringing it back is planned", { type: "workshopDone" }, { inWorkshop: true, visitPlanned: true }, ["=", "=", "=", "=", "=", "=", NO]],
    ["the workshop repair is done, with nothing there", { type: "workshopDone" }, {}, [NO, NO, NO, NO, NO, NO, NO]],
    ["the quote is sent", { type: "quoteSent" }, {}, [NO, NO, "Waiting for approval", NO, NO, NO, NO]],
    ["the quote is sent, from the workshop", { type: "quoteSent" }, { inWorkshop: true }, [NO, "Waiting for approval", "Waiting for approval", NO, NO, NO, NO]],
    ["a yes, with parts to order", { type: "approved", partsToOrder: true }, {}, [NO, NO, NO, "Waiting for parts", NO, NO, NO]],
    ["a yes, with no parts to order", { type: "approved", partsToOrder: false }, {}, [NO, NO, NO, "To book", NO, NO, NO]],
    ["a yes with no parts, in the workshop", { type: "approved", partsToOrder: false }, { inWorkshop: true }, [NO, NO, NO, "In progress", NO, NO, NO]],
    ["a yes with no parts, and a Visit planned", { type: "approved", partsToOrder: false }, { visitPlanned: true }, [NO, NO, NO, "In progress", NO, NO, NO]],
    ["parts are ordered", { type: "partsOrdered" }, {}, ["Waiting for parts", "=", "Waiting for parts", "Waiting for parts", "=", "=", NO]],
    ["parts are ordered, for the workshop", { type: "partsOrdered" }, { inWorkshop: true }, ["Waiting for parts", "Waiting for parts", "Waiting for parts", "Waiting for parts", "=", "=", NO]],
    ["the last part arrives", { type: "partsArrived" }, {}, ["=", "=", "=", "=", "To book", "=", NO]],
    ["the last part arrives, in the workshop", { type: "partsArrived" }, { inWorkshop: true }, ["=", "=", "=", "=", "In progress", "=", NO]],
    ["the last part arrives, with a Visit planned", { type: "partsArrived" }, { visitPlanned: true }, ["=", "=", "=", "=", "In progress", "=", NO]],
    ["a part turns out to be missing", { type: "partsMissing" }, {}, ["Waiting for parts", "=", "=", "=", "=", "=", NO]],
    ["a part turns out to be missing, in the workshop", { type: "partsMissing" }, { inWorkshop: true }, ["Waiting for parts", "Waiting for parts", "=", "=", "=", "=", NO]],
    ["the report is checked", { type: "checked", reason: "Repaired" }, {}, [NO, NO, "Closed", NO, NO, NO, NO]],
    ["the report is checked, SMEG warranty", { type: "checked", reason: "Repaired" }, { joinsClaim: true }, [NO, NO, "To submit to SMEG", NO, NO, NO, NO]],
    ["it is in the claim", { type: "claimed" }, { joinsClaim: true }, [NO, NO, NO, NO, NO, "Closed", NO]],
  ];

  it.each(table)("%s", (_name, event, more, expected) => {
    expect(JOB_STATUSES.map((s) => after(job(s, more), event))).toEqual(expected.map((e, i) => (e === STAYS ? JOB_STATUSES[i] : e)));
  });

  it("covers every visit result", () => {
    const covered = table.flatMap(([, e]) => (e.type === "visitSaved" ? [e.result] : []));
    expect(new Set(covered)).toEqual(new Set(VISIT_RESULTS));
  });
});

describe("moving a Job by hand", () => {
  it("goes from any status to any other, and asks for a reason to close", () => {
    for (const from of JOB_STATUSES)
      for (const to of JOB_STATUSES) {
        expect([from, to, after(job(from), { type: "movedByHand", to, reason: "Cancelled" })]).toEqual([from, to, from === to ? NO : to]);
        if (to === "Closed" && from !== to) expect(after(job(from), { type: "movedByHand", to })).toBe("reason_required");
      }
  });

  it("refuses a status or reason that doesn't exist", () => {
    for (const to of ["Scheduled", "Cancelled", "", undefined]) expect(after(job("To book"), { type: "movedByHand", to })).toBe(NO);
    expect(after(job("To book"), { type: "movedByHand", to: "Closed", reason: "Fixed-ish" })).toBe("reason_required");
  });

  it("forgets the closing reason when a Job opens again", () => {
    expect(applyEvent(job("Closed", { reason: "Cancelled" }), { type: "movedByHand", to: "To book" })).toEqual({ ok: true, job: job("To book") });
  });
});

describe("the closing reason", () => {
  it("comes from the report, and the check can change it", () => {
    const reported = applyEvent(job("In progress"), { type: "visitSaved", result: "Can't be repaired" });
    if (!reported.ok) throw new Error();
    expect(reported.job.reason).toBe("Can't be repaired");
    expect(applyEvent(reported.job, { type: "checked" })).toMatchObject({ job: { status: "Closed", reason: "Can't be repaired" } });
    expect(applyEvent(reported.job, { type: "checked", reason: "Repaired" })).toMatchObject({ job: { status: "Closed", reason: "Repaired" } });
  });

  it("is asked for when the report doesn't settle it", () => {
    expect(after(job("To check"), { type: "checked" })).toBe("reason_required");
  });

  it("stays with a Warranty Job until it is in the claim", () => {
    const waiting = applyEvent(job("To check", { joinsClaim: true }), { type: "checked", reason: "Can't be repaired" });
    if (!waiting.ok) throw new Error();
    expect(applyEvent(waiting.job, { type: "claimed" })).toMatchObject({ job: { status: "Closed", reason: "Can't be repaired" } });
    expect(CLOSING_REASONS).toHaveLength(4);
  });
});

describe("the labels", () => {
  it("Waiting for fee shows only in To book, until the fee is paid", () => {
    const due = { feeBeforeVisit: true };
    expect(jobLabels(job("To book", due))).toEqual(["Waiting for fee"]);
    expect(jobLabels(job("To book", { ...due, feePaid: true }))).toEqual([]);
    expect(jobLabels(job("To book"))).toEqual([]);
    for (const s of JOB_STATUSES.slice(1)) expect(jobLabels(job(s, due))).toEqual([]);
  });

  it("In the workshop stays on while the Job waits, and goes when it is finished or closed", () => {
    const there = { inWorkshop: true };
    const run = (from: JobState, event: JobEvent) => {
      const res = applyEvent(from, event);
      if (!res.ok) throw new Error(res.error);
      return res.job;
    };
    let j = run(job("In progress"), { type: "visitSaved", result: "Taken to the workshop" });
    for (const [event, status] of [
      [{ type: "quoteSent" }, "Waiting for approval"],
      [{ type: "approved", partsToOrder: true }, "Waiting for parts"],
      [{ type: "partsArrived" }, "In progress"],
    ] as [JobEvent, JobStatus][]) {
      j = run(j, event);
      expect([j.status, jobLabels(j)]).toEqual([status, ["In the workshop"]]);
    }
    expect(jobLabels(run(j, { type: "workshopDone" }))).toEqual([]);
    expect(jobLabels(run(j, { type: "visitSaved", result: "Finished" }))).toEqual([]);
    expect(run(job("Waiting for approval", there), { type: "movedByHand", to: "Closed", reason: "Client declined" }).inWorkshop).toBe(false);
  });
});

describe("a report that is corrected (ADR 0019)", () => {
  const left = (result: (typeof VISIT_RESULTS)[number]) => {
    const res = applyEvent(job("In progress"), { type: "visitSaved", result });
    if (!res.ok) throw new Error(res.error);
    return res.job;
  };

  it("takes the Job where the right result would have, from any result to any other", () => {
    for (const from of VISIT_RESULTS) for (const result of VISIT_RESULTS) expect([from, result, applyEvent(left(from), { type: "reportCorrected", from, result })]).toEqual([from, result, { ok: true, job: left(result) }]);
  });

  it("leaves a Job alone that somebody went on with", () => {
    const corrected = { type: "reportCorrected", from: "Parts needed", result: "Finished" } as const;
    for (const now of [job("Waiting for approval"), job("Waiting for parts"), job("To submit to SMEG"), job("Closed", { reason: "Repaired" }), job("To check", { visitPlanned: true })]) {
      expect(applyEvent(now, corrected)).toEqual({ ok: true, job: now });
    }
  });
});
