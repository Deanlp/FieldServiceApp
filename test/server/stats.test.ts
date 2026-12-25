import { describe, expect, it } from "vitest";
import { harness } from "../support/auth";

async function setup() {
  const h = harness({ stats: true });
  let owner = await h.setupOwner();
  const call = (method: string, path: string, body?: unknown, cookie = owner) => h.call(method, path, body, cookie);
  /** Office sessions last 14 days, so tests that jump the clock further sign in again. */
  const later = async (days: number, minutes = 0) => {
    h.deps.clock.advanceDays(days);
    h.deps.clock.advanceMinutes(minutes);
    owner = await h.signIn("owner@example.co.za");
  };
  const customer = (await call("POST", "/api/contacts", { kind: "person", name: "Nandi Example", phones: ["082 123 4567"] })).body.contact;
  const smeg = (await call("POST", "/api/contacts", { kind: "organisation", name: "SMEG SA", phones: ["011 555 0025"], isPartner: true })).body.contact;
  const hirsch = (await call("POST", "/api/contacts", { kind: "organisation", name: "Hirsch's", phones: ["021 555 0101"], isPartner: true })).body.contact;

  const job = async (o: { type?: string; brand?: string; model?: string; fault?: string; channel?: string; partner?: { id: string }; warranty?: boolean; cancel?: boolean } = {}) => {
    const created = (
      await call("POST", "/api/jobs", {
        customerId: customer.id,
        serviceAddress: { line: "14 Kettle Lane", suburb: "Milkwood" },
        leadChannel: o.channel ?? (o.partner ? "Partner" : "Repeat"),
        partnerId: o.partner?.id,
        warranty: o.warranty ?? false,
        appliance: { type: o.type ?? "Oven", brand: o.brand, model: o.model },
        reportedFault: "Not working",
        faultCategory: o.fault,
      })
    ).body;
    if (created.error) throw new Error(created.error);
    if (o.cancel) await call("POST", `/api/jobs/${created.id}/transition`, { to: "Closed", reason: "Cancelled" });
    return created;
  };
  const stats = (query = "from=2026-11-01&to=2026-11-30") => call("GET", `/api/stats?${query}`);
  return { h, get owner() { return owner; }, call, job, stats, smeg, hirsch, later };
}

describe("date range", () => {
  it("defaults to the last 3 months to today (Cape Town)", async () => {
    const { later, job, stats } = await setup();
    await job({ type: "Oven" }); // 2 Nov 2026
    await later(100); // 10 Feb 2027
    await job({ type: "Hob" });

    const res = await stats("");

    expect(res.body.range).toEqual({ from: "2026-11-10", to: "2027-02-10" });
    expect(res.body.applianceTypes).toEqual([{ label: "Hob", jobs: 1 }]);
  });

  it("only counts Jobs created inside the range, by Cape Town date", async () => {
    const { h, job, stats } = await setup();
    await job({ type: "Oven" }); // 2 Nov
    h.deps.clock.advanceDays(10);
    await job({ type: "Hob" }); // 12 Nov

    expect((await stats("from=2026-11-01&to=2026-11-05")).body.applianceTypes).toEqual([{ label: "Oven", jobs: 1 }]);
    expect((await stats("from=2026-11-12&to=2026-11-12")).body.applianceTypes).toEqual([{ label: "Hob", jobs: 1 }]);
    expect((await stats("from=2026-11-01&to=2026-11-30")).body.applianceTypes.length).toBe(2);
  });

  it("refuses bad dates and backwards ranges", async () => {
    const { stats } = await setup();

    expect((await stats("from=2026-02-30&to=2026-03-01")).body.error).toBe("invalid_date");
    expect((await stats("from=2026-11-10&to=2026-11-01")).body.error).toBe("invalid_range");
  });
});

describe("what we repair", () => {
  it("counts Jobs by appliance type, brand and model, most common first, leaving out cancelled Jobs", async () => {
    const { job, stats } = await setup();
    await job({ type: "Oven", brand: "SMEG", model: "sf6341gvx" });
    await job({ type: "Oven", brand: "SMEG", model: "SF6341GVX" });
    await job({ type: "Oven", brand: "Bosch", model: "HBA5" });
    await job({ type: "Hob", brand: "SMEG" });
    await job({ type: "Hob" });
    await job({ type: "Fridge / freezer", brand: "SMEG", cancel: true });

    const { body } = await stats();

    expect(body.applianceTypes).toEqual([{ label: "Oven", jobs: 3 }, { label: "Hob", jobs: 2 }]);
    expect(body.brands).toEqual([{ label: "SMEG", jobs: 3 }, { label: "(not recorded)", jobs: 1 }, { label: "Bosch", jobs: 1 }].sort((a, b) => b.jobs - a.jobs || a.label.localeCompare(b.label)));
    expect(body.models).toEqual([
      { brand: "SMEG", model: "SF6341GVX", jobs: 2 },
      { brand: "Bosch", model: "HBA5", jobs: 1 },
    ]);
    expect(body.totals).toEqual({ jobs: 6, cancelled: 1 });
  });

  it("shows the most common fault categories, filterable by model, and how many Jobs aren't categorised yet", async () => {
    const { job, stats } = await setup();
    await job({ model: "SF6341GVX", fault: "Ignition" });
    await job({ model: "SF6341GVX", fault: "Ignition" });
    await job({ model: "SF6341GVX", fault: "Not heating" });
    await job({ model: "HBA5", fault: "Water leak" });
    await job({ model: "HBA5" });

    const all = (await stats()).body;
    const smeg = (await stats("from=2026-11-01&to=2026-11-30&model=sf6341gvx")).body;

    expect(all.faultCategories).toEqual([
      { label: "Ignition", jobs: 2 },
      { label: "Not heating", jobs: 1 },
      { label: "Water leak", jobs: 1 },
    ]);
    expect(all.uncategorised).toBe(1);
    expect(all.model).toBeNull();
    expect(smeg.faultCategories).toEqual([{ label: "Ignition", jobs: 2 }, { label: "Not heating", jobs: 1 }]);
    expect(smeg.uncategorised).toBe(0);
    expect(smeg.model).toBe("SF6341GVX");
  });
});

describe("where work comes from", () => {
  it("counts Jobs by Lead Channel and by Partner, showing how many were cancelled", async () => {
    const { job, stats, smeg, hirsch } = await setup();
    await job({ partner: smeg });
    await job({ partner: smeg });
    await job({ partner: smeg, cancel: true });
    await job({ partner: hirsch });
    await job({ channel: "Google" });
    await job({ channel: "Google", cancel: true });
    await job({ channel: "Repeat" });

    const { body } = await stats();

    expect(body.leadChannels).toEqual([
      { label: "Partner", jobs: 4, cancelled: 1 },
      { label: "Google", jobs: 2, cancelled: 1 },
      { label: "Repeat", jobs: 1, cancelled: 0 },
    ]);
    expect(body.partners).toEqual([
      { partnerId: smeg.id, label: "SMEG SA", jobs: 3, cancelled: 1 },
      { partnerId: hirsch.id, label: "Hirsch's", jobs: 1, cancelled: 0 },
    ]);
  });
});

describe("warranty against private", () => {
  it("counts per month across the range, with empty months shown as zero", async () => {
    const { later, job, stats } = await setup();
    await job({ warranty: true });
    await job({ warranty: true });
    await job({ warranty: false });
    await later(35); // 7 Dec
    await job({ warranty: false });

    const { body } = await stats("from=2026-11-01&to=2027-01-31");

    expect(body.warrantyByMonth).toEqual([
      { month: "2026-11", warranty: 2, private: 1 },
      { month: "2026-12", warranty: 0, private: 1 },
      { month: "2027-01", warranty: 0, private: 0 },
    ]);
  });

  it("puts a Job created at 00:30 Cape Town on the 1st into the new month", async () => {
    const { later, job, stats } = await setup();
    await later(28, 14 * 60 + 30); // 22:30 UTC on 30 Nov = 00:30 on 1 Dec in Cape Town
    await job({ warranty: true });

    const { body } = await stats("from=2026-11-01&to=2026-12-31");

    expect(body.warrantyByMonth).toEqual([
      { month: "2026-11", warranty: 0, private: 0 },
      { month: "2026-12", warranty: 1, private: 0 },
    ]);
  });
});

describe("CSV downloads", () => {
  it("downloads each table as a CSV file for the same range", async () => {
    const { h, job, owner } = await setup();
    await job({ type: "Oven" });
    await job({ type: "Oven" });
    await job({ type: "Hob" });

    const res = await h.callRaw("GET", "/api/stats/csv/appliance-types?from=2026-11-01&to=2026-11-30", undefined, {}, owner);

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/csv");
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="appliance-types_2026-11-01_to_2026-11-30.csv"');
    expect(await res.text()).toBe("Appliance type,Jobs\r\nOven,2\r\nHob,1\r\n");
  });

  it.each([
    ["brands", "Brand,Jobs"],
    ["models", "Brand,Model,Jobs"],
    ["faults", "Fault category,Jobs"],
    ["lead-channels", "Lead channel,Jobs,Cancelled"],
    ["partners", "Partner,Jobs,Cancelled"],
    ["warranty-by-month", "Month,Warranty Jobs,Private Jobs"],
  ])("offers %s with the right columns", async (report, header) => {
    const { h, owner } = await setup();

    const res = await h.callRaw("GET", `/api/stats/csv/${report}?from=2026-11-01&to=2026-11-30`, undefined, {}, owner);

    expect(res.status).toBe(200);
    expect((await res.text()).split("\r\n")[0]).toBe(header);
  });

  it("quotes commas and neutralises spreadsheet formulas in user-entered names", async () => {
    const { h, call, job, owner } = await setup();
    await call("POST", "/api/picklists/brand", { value: '=HYPERLINK("http://evil")' });
    await call("POST", "/api/picklists/brand", { value: "Sample, Jones & Co" });
    await job({ brand: '=HYPERLINK("http://evil")' });
    await job({ brand: "Sample, Jones & Co" });

    const text = await (await h.callRaw("GET", "/api/stats/csv/brands?from=2026-11-01&to=2026-11-30", undefined, {}, owner)).text();

    expect(text).toContain(`"'=HYPERLINK(""http://evil"")",1`);
    expect(text).toContain('"Sample, Jones & Co",1');
  });

  it("returns 404 for an unknown table", async () => {
    const { h, owner } = await setup();
    expect((await h.callRaw("GET", "/api/stats/csv/secrets", undefined, {}, owner)).status).toBe(404);
  });
});

describe("access", () => {
  it("is for the Office only", async () => {
    const { h, call, owner } = await setup();
    await call("POST", "/api/users", { name: "Tech", email: "tech@example.co.za", role: "technician" });
    const tech = await h.signIn("tech@example.co.za");

    expect((await call("GET", "/api/stats?from=2026-11-01&to=2026-11-30", undefined, tech)).status).toBe(403);
    expect((await h.callRaw("GET", "/api/stats/csv/brands", undefined, {}, tech)).status).toBe(403);
    expect((await h.callRaw("GET", "/api/stats/csv/brands", undefined, {})).status).toBe(401);
    expect(owner).toBeTruthy();
  });
});
