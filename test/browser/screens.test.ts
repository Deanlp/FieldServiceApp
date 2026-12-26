import type { Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { flaws, ORIGIN, send, signIn, startApp, type App } from "./app";

const PHONE = { width: 360, height: 740 };
const COMPUTER = { width: 1280, height: 800 };
const inCapeTown = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: "Africa/Johannesburg" });
const TODAY = inCapeTown(new Date());
/** Set to a folder to keep a picture of every screen. */
const SHOTS = process.env.SHOTS;

let app: App;
let office: Page;
let technician: Page;
const elsewhere: string[] = [];
const broken: string[] = [];
let contact: { id: string };
let visit: { id: string };
let paid: { id: string; number: number };
let fee: { number: number };
let errand: { id: string; number: number };
const claim: { id: string; number: number }[] = []; // warranty jobs that wait for the monthly claim

beforeAll(async () => {
  app = await startApp();
  office = await signIn(app, "owner@example.co.za", { viewport: PHONE });
  const tech = await send(office, "POST", "/users", { name: "Tumi Technician", email: "tumi@example.co.za", role: "technician", phone: "082 555 0110" });
  await send(office, "POST", "/users", { name: "Themba Technician", email: "themba@example.co.za", role: "technician", phone: "" });

  const add = (name: string, phone: string, line: string, suburb: string) =>
    send(office, "POST", "/contacts", { kind: "person", name, phones: [phone], email: `${name.split(" ")[0]!.toLowerCase()}@example.co.za`, addresses: [{ line, suburb }] }).then((r) => r.contact);
  contact = await add("Nandi Example", "082 555 0101", "14 Kettle Lane, Unit 4 of the Long Name Gardens", "Milkwood");
  const agent = await add("Marguerite van der Voorbeeld-Placeholder", "083 555 0122", "2 Lantern Road", "Seaview");
  const job = (body: object) =>
    send(office, "POST", "/jobs", {
      customerId: contact.id, payerId: contact.id, serviceAddress: { line: "14 Kettle Lane, Unit 4 of the Long Name Gardens", suburb: "Milkwood" }, warranty: false, feeBeforeVisit: false,
      appliance: { type: "Oven", brand: "SMEG", model: "OV-DEMO60", serialNumber: "SN-DEMO-0604" }, reportedFault: "The door won't close and the light stays on.", ...body,
    });
  // A partner whose jobs need the signed release form, by the rule in Settings.
  fee = await job({ feeBeforeVisit: true, partnerId: "azoza", partnerReference: "000205", appliance: { type: "Washing machine" }, reportedFault: "Not cold" });
  paid = await job({ warranty: true, gateCode: "#4321", partnerId: "smeg", partnerReference: "000104", payerId: agent.id });
  const waiting = await job({ reportedFault: "Loud noise on spin" });
  const ordered = await job({ reportedFault: "Leaks at the front" });
  const done = await job({ reportedFault: "Trips the power" });
  visit = await send(office, "POST", `/jobs/${paid.id}/visits`, { technicianId: tech.id, date: TODAY });
  await send(office, "POST", `/jobs/${waiting.id}/visits`, { technicianId: tech.id, date: TODAY });
  await send(office, "POST", `/jobs/${paid.id}/parts`, { partNumber: "DEMO-1102", description: "Door seal" });
  await send(office, "POST", `/jobs/${paid.id}/parts/move`, { from: "Needed", to: "Arrived" });
  await send(office, "POST", `/jobs/${ordered.id}/parts`, { partNumber: "DEMO-1101", description: "Bearing kit" });
  await send(office, "POST", `/jobs/${ordered.id}/parts/move`, { from: "Needed", to: "Ordered", supplier: "Demo Supplies", orderNumber: "PO-000", expectedDate: "2026-01-09" });
  // To-dos for two people, and a job that is only assigned.
  errand = await job({ reportedFault: "The knob is loose" });
  await send(office, "PUT", `/jobs/${errand.id}/assigned`, { who: tech.id });
  const me = await send(office, "GET", "/me");
  await send(office, "POST", "/todos", { what: "Fetch the bearing kit at the counter of Demo Supplies, and ask them for the long screws that were left out last time", who: tech.id, due: "2026-01-05", job: ordered.id });
  await send(office, "POST", "/todos", { what: "Hand in the van's papers", who: tech.id });
  await send(office, "POST", "/todos", { what: "Phone the agent about the keys", who: me.id, due: TODAY, job: paid.id });
  await send(office, "POST", `/jobs/${done.id}/transition`, { to: "Closed", reason: "Repaired" });
  for (const partnerReference of ["000301", "000302", "000303"]) claim.push(await job({ warranty: true, partnerId: "smeg", partnerReference }));
  for (const c of claim) await send(office, "POST", `/jobs/${c.id}/transition`, { to: "To submit to SMEG" });

  technician = await signIn(app, "tumi@example.co.za", { viewport: PHONE });
  for (const page of [office, technician]) {
    page.on("request", (r) => { if (!r.url().startsWith(`${ORIGIN}/`) && !r.url().startsWith("blob:")) elsewhere.push(r.url()); });
    page.on("pageerror", (e) => broken.push(e.message));
    page.on("console", (m) => { if (/content security policy|permissions policy/i.test(m.text())) broken.push(m.text()); });
  }
}, 120_000);
afterAll(() => app?.stop());

const heading = (page: Page) => page.locator("#main h1");
/** What the app keeps on this phone. */
const kept = (page: Page) => page.evaluate(() => Object.entries(localStorage).map(([k, v]) => `${k} ${v}`));
const at = (page: Page) => page.url().slice(ORIGIN.length);

/** Opens a screen by its address, as a refresh or a shared link would, in every size and in light and dark. */
async function check(page: Page, address: string, title: string, ready?: string) {
  const wrong: string[] = [];
  for (const [size, viewport] of Object.entries({ phone: PHONE, computer: COMPUTER })) {
    for (const colorScheme of ["light", "dark"] as const) {
      await page.setViewportSize(viewport);
      await page.emulateMedia({ colorScheme });
      await page.goto(address);
      await expect.poll(() => heading(page).textContent()).toBe(title);
      await page.waitForLoadState("networkidle");
      if (ready) await page.getByText(ready).first().waitFor();
      expect(at(page)).toBe(address);
      expect(await page.getByText("Loading…").count()).toBe(0);
      wrong.push(...(await flaws(page)).map((f) => `${size}, ${colorScheme}: ${f}`));
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/${page === technician ? "technician-" : ""}${address.replace(/\W+/g, "-").slice(1, 70)}-${size}-${colorScheme}.png`, fullPage: true });
    }
  }
  expect(wrong).toEqual([]);
}

describe("every screen has its own address, and the agreed look", { timeout: 60_000 }, () => {
  it.each<[string, () => string, () => string, string?]>([
    ["Jobs", () => "/jobs", () => "Jobs", "Nandi Example"],
    ["Jobs in one status", () => "/jobs?status=In+progress", () => "Jobs", "Nandi Example"],
    ["the jobs for the claim", () => "/jobs?status=To+submit+to+SMEG", () => "Jobs", "In the claim, close it"],
    ["the jobs closed in a month", () => "/jobs?status=Closed&closed=2026-12", () => "Jobs", "Closed in"],
    ["a new job", () => "/jobs/new", () => "New job"],
    ["a job", () => `/jobs/AR${paid.number}`, () => `AR${paid.number}`, "Tumi Technician"],
    ["a job that waits for the fee", () => `/jobs/AR${fee.number}`, () => `AR${fee.number}`, "Fee is paid"],
    ["the planner", () => "/planner", () => "Planner", "Tumi Technician, today"],
    ["the planner on another day", () => "/planner?day=2027-02-10", () => "Planner", "Nothing planned."],
    ["Parts", () => "/parts", () => "Parts", "was due"],
    ["Parts in one step", () => "/parts?status=Arrived", () => "Parts", "Door seal"],
    ["To-dos", () => "/to-dos", () => "To-dos", "Phone the agent about the keys"],
    ["People", () => "/people", () => "People", "Nandi Example"],
    ["the companies", () => "/people?show=companies", () => "People", "Milkwood Rentals"],
    ["merging two contacts", () => `/people/${contact.id}/merge`, () => "Merge", "When Nandi Example is in the app twice"],
    ["a contact", () => `/people/${contact.id}`, () => "Nandi Example", "Milkwood"],
    ["a contact from Bigin", () => "/people/copied", () => "Peter Sample", "Change this in Bigin"],
    ["the report of a visit", () => `/jobs/AR${paid.number}/visits/${visit.id}/report`, () => "Visit report", "There is no report yet."],
    ["a job from Bigin", () => "/jobs/AR501", () => "AR501", "Service report from Bigin"],
    ["a message", () => `/jobs/AR${paid.number}/message`, () => "Message", "Marguerite van der Voorbeeld-Placeholder"],
    ["a message that needs something filled in", () => "/jobs/AR501/message?kind=parts-ordered", () => "Message", "Fill in [date] first."],
    ["a company", () => "/people/company", () => "Milkwood Rentals", "Peter Sample"],
    ["a new contact", () => "/people/new", () => "New contact"],
    ["a new company", () => "/people/new?kind=company", () => "New company", "Email for quotes and invoices"],
    ["a new job for a contact", () => `/people/${contact.id}/new-job`, () => "New job", "Nandi Example"],
    ["a new job for another appliance", () => `/jobs/new?like=AR${paid.number}`, () => "New job", "Marguerite van der Voorbeeld-Placeholder"],
    ["Settings", () => "/settings", () => "Settings", "Partners"],
    ["clearing the test records, once something came from Bigin", () => "/test-records", () => "Clear the test records", "Records from Bigin are here"],
    ["Users", () => "/users", () => "Users", "Themba Technician"],
  ])("the owner's: %s", (_, address, title, ready) => check(office, address(), title(), ready));

  it.each<[string, () => string, () => string, string?]>([
    ["My day", () => "/my-day", () => "My day", "Nandi Example"],
    ["My jobs", () => "/my-jobs", () => "My jobs", "Nandi Example"],
    ["a job", () => `/jobs/AR${paid.number}`, () => `AR${paid.number}`, "Start the visit"],
    ["a job that isn't theirs", () => "/jobs/AR501", () => "Job", "It isn't there, or it isn't one of yours."],
    ["a message", () => `/visits/${visit.id}/message`, () => "Message", "Open in WhatsApp"],
    ["a screen of the office", () => "/users", () => "Nothing here"],
  ])("a technician's: %s", (_, address, title, ready) => check(technician, address(), title(), ready));

  it("the visit report", async () => {
    await check(technician, `/visits/${visit.id}/finish`, "Visit report", "Photograph the appliance, not the home");

    // Everything that the form can show, on a small phone.
    await technician.getByLabel("Not finished").check();
    await technician.getByLabel("Door seal was the wrong part").check();
    await technician.getByLabel("Part", { exact: true }).fill("Hinge");
    await technician.getByRole("button", { name: "Add this part" }).click();
    await technician.getByText("no number yet").waitFor();

    // A number that looks private gets a warning.
    await technician.getByLabel("What was wrong").fill("The client's ID is 800101 5009 087.");
    await technician.getByText("This looks like an ID number.").waitFor();
    expect(await flaws(technician)).toEqual([]);
    if (SHOTS) await technician.screenshot({ path: `${SHOTS}/private-number.png`, fullPage: true });

    // It is all still there after a refresh, until they throw it away.
    await technician.reload();
    await expect.poll(() => technician.getByLabel("What was wrong").inputValue()).toBe("The client's ID is 800101 5009 087.");
    expect(await technician.getByLabel("Door seal was the wrong part").isChecked()).toBe(true);
    technician.once("dialog", (d) => d.accept());
    await technician.getByRole("button", { name: "Throw away what I typed" }).click();
    await expect.poll(() => technician.getByLabel("What was wrong").inputValue()).toBe("");
    expect(await kept(technician)).toEqual([]);
  });

  it("the forms that open inside a screen", async () => {
    const forms: [string, string[]][] = [
      [`/jobs/AR${paid.number}`, ["Move by hand", "Move", "Add a part", "Edit the problem"]],
      [`/jobs/AR${paid.number}`, ["Edit the people"]],
      [`/jobs/AR${paid.number}`, ["Edit the appliance"]],
      [`/people/${contact.id}`, ["Edit"]],
      [`/people/${contact.id}/new-job`, ["+ Purchase date, fault category, billing contact's own number"]],
      ["/settings", ["Change the wording", "Edit"]],
      ["/users", ["Edit"]],
    ];
    await office.setViewportSize(PHONE);
    await office.emulateMedia({ colorScheme: "light" });
    for (const [address, buttons] of forms) {
      await office.goto(address);
      for (const name of buttons) await office.getByRole("button", { name, exact: true }).first().click();
      expect(await flaws(office), address).toEqual([]);
      if (SHOTS) await office.screenshot({ path: `${SHOTS}/form-${address.replace(/\W+/g, "-").slice(1, 40)}-${buttons.at(-1)!.replace(/\W+/g, "-")}.png`, fullPage: true });
    }
  });

  it("come with the headers that keep other websites out", async () => {
    for (const address of ["/jobs", "/", "/manifest.webmanifest"]) {
      const headers = (await office.request.get(address)).headers();
      expect(headers["content-security-policy"]).toContain("default-src 'none'; script-src 'self'");
      expect(headers).toMatchObject({ "x-frame-options": "DENY", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "strict-transport-security": "max-age=31536000" });
    }
  });

  it("signing in", async () => {
    const page = await (await app.browser.newContext({ baseURL: ORIGIN })).newPage();
    for (const address of ["/jobs", "/setup"]) {
      await page.setViewportSize(PHONE);
      await page.goto(address);
      await expect.poll(() => heading(page).or(page.locator("h1")).first().textContent()).toBe("Happy Appliances");
      expect(await flaws(page)).toEqual([]);
    }
  });
});

describe("finding the way", { timeout: 60_000 }, () => {
  it("searches the jobs while typing, and keeps the search out of the address", async () => {
    await office.setViewportSize(PHONE);
    await office.goto("/jobs");
    await office.getByRole("button", { name: /^Open \d+$/ }).waitFor();
    await office.getByLabel("Search").pressSequentially("trips the power nandi");
    await office.getByText("No jobs match. Try another word.").waitFor();
    await office.getByLabel("Search").fill("nandi milkwood");
    await office.getByText("Waiting for the assessment fee").waitFor();
    expect(await office.locator(".list .item").count()).toBe(8); // the ninth is closed
    expect(at(office)).toBe("/jobs");
    await office.reload(); // and it is still there
    await office.getByText("Waiting for the assessment fee").waitFor();
    expect(await office.getByLabel("Search").inputValue()).toBe("nandi milkwood");
    await office.getByLabel("Search").fill("0604");
    await office.getByRole("button", { name: "Closed 1", exact: true }).click();
    await expect.poll(() => office.locator(".list .item").count()).toBe(1);
    await office.getByRole("link", { name: "Jobs", exact: true }).click(); // the tab starts afresh
    await expect.poll(() => office.getByLabel("Search").inputValue()).toBe("");
    expect(at(office)).toBe("/jobs");
  });

  it("changes a job where it stands, with the address of the new person offered", async () => {
    await office.goto(`/jobs/AR${fee.number}`);
    await office.getByRole("button", { name: "Edit the people" }).click();
    await office.getByLabel("Someone else? Find them").fill("Marguerite");
    await office.getByRole("button", { name: "Marguerite van der Voorbeeld-Placeholder" }).click();
    await office.getByRole("button", { name: "Use 2 Lantern Road, Seaview" }).click();
    await office.getByLabel("Gate code").fill("#0000");
    await office.getByRole("button", { name: "Save", exact: true }).click();
    await office.getByText("Wiped when the job closes").waitFor();
    await office.getByText("2 Lantern Road, Seaview", { exact: true }).waitFor();
    await office.getByText("History", { exact: true }).click();
    await office.getByText("At the address: Nandi Example → Marguerite van der Voorbeeld-Placeholder").waitFor();
    await office.getByText("Gate code added").waitFor();
    expect(await flaws(office)).toEqual([]);
    if (SHOTS) await office.screenshot({ path: `${SHOTS}/after-an-edit.png`, fullPage: true });
  });

  /** What the app would open, without going there. */
  const whatsApp = async (page: Page) => {
    const opened: URL[] = [];
    await page.context().route("https://wa.me/**", (r) => (opened.push(new URL(r.request().url())), r.fulfill({ body: "WhatsApp" })));
    return opened;
  };

  it("opens a message in WhatsApp as it was changed, and notes it on the job", async () => {
    const opened = await whatsApp(office);
    await office.goto(`/jobs/AR${paid.number}`);
    await office.getByRole("link", { name: "Tell the client the day" }).click();
    const text = office.getByRole("textbox", { name: "Message" });
    await expect.poll(() => text.inputValue()).toMatch(/^Hi Nandi, your visit for the oven is booked for .+\. Tumi Technician will be coming\./);
    await text.fill((await text.inputValue()).replace("Will someone be home?", "Môre! Nandi's gate:\nring twice & wait."));
    await office.getByLabel(/^Marguerite/).check();
    await expect.poll(() => text.inputValue()).toMatch(/^Hi Marguerite, .+Nandi's gate:\nring twice & wait\.\n\nHappy Appliances$/s);
    const final = await text.inputValue();
    // Another message and back again keeps what was changed.
    await office.getByRole("button", { name: "Quote ready" }).click();
    await expect.poll(() => text.inputValue()).toContain("your quote is in your email");
    await office.getByRole("button", { name: "Visit booked" }).click();
    expect(await text.inputValue()).toBe(final);
    const [tab] = await Promise.all([office.waitForEvent("popup"), office.getByRole("link", { name: "Open in WhatsApp" }).click()]);
    await office.getByText("Opened in WhatsApp for Marguerite van der Voorbeeld-Placeholder, and noted on the job.").waitFor();
    await expect.poll(() => opened.length).toBe(1);
    expect([opened[0]!.pathname, opened[0]!.searchParams.get("text")]).toEqual(["/27835550122", final]);
    await tab.close();
    expect(await flaws(office)).toEqual([]);
    if (SHOTS) await office.screenshot({ path: `${SHOTS}/message-noted.png`, fullPage: true });
    await office.getByRole("link", { name: `Back to AR${paid.number}` }).click();
    await office.getByText(/^Opened in WhatsApp for Marguerite.+083 555 0122, by Olive Owner/).waitFor();
    await office.getByText("Read it").click();
    await office.getByText("ring twice & wait.").waitFor();
    expect(await flaws(office)).toEqual([]);
    if (SHOTS) await office.screenshot({ path: `${SHOTS}/job-with-message.png`, fullPage: true });
  });

  it("says so when the note couldn't be saved, and saves it again", async () => {
    await office.goto(`/jobs/AR${paid.number}/message?kind=finished`);
    await office.route("**/messages", (r) => r.abort(), { times: 1 });
    const [tab] = await Promise.all([office.waitForEvent("popup"), office.getByRole("link", { name: "Open in WhatsApp" }).click()]);
    await tab.close();
    await office.getByText("WhatsApp was opened, but that isn't noted on the job yet.").waitFor();
    expect(await flaws(office)).toEqual([]);
    await office.getByRole("button", { name: "Note it again" }).click();
    await office.getByText("This message also goes to Marguerite").waitFor();
    await office.getByRole("button", { name: "Write it to them" }).click();
    await expect.poll(() => office.getByLabel(/^Marguerite/).isChecked()).toBe(true);
  });

  it("offers to copy the text when the number isn't valid", async () => {
    await office.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: ORIGIN });
    const odd = (await send(office, "POST", "/contacts", { kind: "person", name: "Odile Number", phones: ["072 555 014 (old)"], keepNumbers: true })).contact;
    const job = await send(office, "POST", "/jobs", { customerId: odd.id, serviceAddress: { line: "", suburb: "Milkwood" }, appliance: { type: "Oven" }, reportedFault: "Cold" });
    await office.goto(`/jobs/AR${job.number}/message`);
    await office.getByText("Check this number").waitFor();
    expect(await office.getByRole("link", { name: "Open in WhatsApp" }).count()).toBe(0);
    await office.getByRole("button", { name: "Copy text" }).click();
    await office.getByText("Copied", { exact: true }).waitFor();
    expect(await office.evaluate(() => navigator.clipboard.readText())).toBe(await office.getByRole("textbox", { name: "Message" }).inputValue());
    expect(await flaws(office)).toEqual([]);
    if (SHOTS) await office.screenshot({ path: `${SHOTS}/message-odd-number.png`, fullPage: true });
  });

  it("opens WhatsApp for somebody with a number from another country", async () => {
    const opened = await whatsApp(office);
    await office.goto("/people/new");
    await office.getByLabel("Name").fill("Olivia Overseas");
    await office.getByLabel("WhatsApp number").fill("+44 (0)20 7946 0958");
    await office.getByLabel("Suburb").fill("Milkwood");
    await office.getByRole("button", { name: "Save", exact: true }).click();
    await office.getByRole("link", { name: "+44 207 946 0958" }).waitFor();
    if (SHOTS) await office.screenshot({ path: `${SHOTS}/overseas-contact.png`, fullPage: true });
    const id = at(office).split("/").pop();
    const job = await send(office, "POST", "/jobs", { customerId: id, serviceAddress: { line: "", suburb: "Milkwood" }, appliance: { type: "Oven" }, reportedFault: "Cold", feeBeforeVisit: false });
    await office.goto(`/jobs/AR${job.number}/message?kind=booked`);
    await office.getByText("+44 207 946 0958").waitFor();
    expect(await office.getByText("Check this number").count()).toBe(0);
    if (SHOTS) await office.screenshot({ path: `${SHOTS}/overseas-message.png`, fullPage: true });
    const [tab] = await Promise.all([office.waitForEvent("popup"), office.getByRole("link", { name: "Open in WhatsApp" }).click()]);
    await tab.close();
    await office.getByText("Opened in WhatsApp for Olivia Overseas, and noted on the job.").waitFor();
    expect(opened.at(-1)!.pathname).toBe("/442079460958");
  });

  it("plans a day in driving order, which the technician sees too", async () => {
    await office.goto("/planner");
    const day = office.getByRole("region", { name: "Tumi Technician" });
    const refs = async (page: Page | typeof day) => (await page.locator(".stops strong").allTextContents()).map((r) => r.trim());
    await day.getByText("today").waitFor();
    const before = await refs(day);
    expect(before.length).toBeGreaterThan(1);

    // The job that waits for its fee is last, and can still be added.
    expect(await office.locator(".to-book").last().textContent()).toContain("Waiting for fee");
    const waiting = office.locator(".to-book").filter({ hasText: `AR${fee.number}` });
    await waiting.getByRole("button", { name: "Add anyway to Tumi Technician" }).click();
    const added = `AR${fee.number}`;
    await expect.poll(() => refs(day)).toEqual([...before, added]);
    await office.getByRole("link", { name: "Tell the client the day" }).waitFor();
    expect(await flaws(office)).toEqual([]);
    if (SHOTS) await office.screenshot({ path: `${SHOTS}/planner-added.png`, fullPage: true });

    for (let i = 0; i < before.length; i++) {
      await day.getByRole("button", { name: `Move ${added} up` }).click();
      await expect.poll(() => refs(day).then((r) => r.indexOf(added))).toBe(before.length - 1 - i);
    }
    expect(await day.getByRole("button", { name: `Move ${added} up` }).count()).toBe(0);
    await technician.goto("/my-day");
    await expect.poll(() => technician.locator(".day-stop").first().textContent()).toContain("Not cold");

    // To another technician, and then off the day.
    await day.getByRole("button", { name: `Move ${added} to another day or technician` }).click();
    await day.locator(".stop-form select").selectOption({ label: "Themba Technician" });
    expect(await flaws(office)).toEqual([]);
    if (SHOTS) await office.screenshot({ path: `${SHOTS}/planner-move.png`, fullPage: true });
    await day.getByRole("button", { name: "Move it" }).click();
    const theirs = office.getByRole("region", { name: "Themba Technician" });
    await expect.poll(() => refs(theirs)).toEqual([added]);
    expect(await refs(day)).toEqual(before);
    await theirs.getByRole("button", { name: `Take ${added} off this day` }).click();
    await theirs.getByText("Nothing planned.").waitFor();
    await office.locator(".to-book").filter({ hasText: added }).waitFor();
  });

  it("gives a technician only their two messages, from the visit", async () => {
    const opened = await whatsApp(technician);
    await technician.goto("/my-day");
    const stop = technician.locator(".day-stop").first();
    await stop.getByText("Take along: 1 × DEMO-1102 Door seal").waitFor();
    expect(await stop.textContent()).toContain("Gate code #4321");
    await stop.getByRole("link", { name: "Job history" }).click();
    await expect.poll(() => heading(technician).textContent()).toBe(`AR${paid.number}`);
    await technician.getByText("Marguerite van der Voorbeeld-Placeholder").waitFor();
    await technician.getByRole("link", { name: "On my way" }).click();
    await expect.poll(() => technician.getByRole("group", { name: "Which message" }).getByRole("button").allTextContents()).toEqual(["On the way", "Job finished"]);
    await technician.getByRole("button", { name: "On the way" }).click();
    const [tab] = await Promise.all([technician.waitForEvent("popup"), technician.getByRole("link", { name: "Open in WhatsApp" }).click()]);
    await tab.close();
    await technician.getByText("and noted on the job").waitFor();
    expect(opened[0]!.searchParams.get("text")).toContain("it's Tumi Technician from Happy Appliances");
    await technician.goto(`/visits/${visit.id}/message?kind=quote`);
    await technician.getByText("Pick a message.").waitFor();
    expect(await flaws(technician)).toEqual([]);
  });

  it("goes back to the list as it was", async () => {
    await office.setViewportSize(PHONE);
    await office.goto("/jobs");
    await office.getByRole("button", { name: "Closed" }).click();
    expect(at(office)).toBe("/jobs?status=Closed");
    await office.getByRole("link", { name: "Repaired, closed" }).click();
    await expect.poll(() => heading(office).textContent()).toMatch(/^AR\d+$/);
    await office.locator("#main").getByRole("link", { name: "Jobs", exact: true }).click(); // the way back, at the top
    await expect.poll(() => at(office)).toBe("/jobs?status=Closed");
    await office.goBack();
    await office.goForward();
    await office.reload();
    await expect.poll(() => office.getByText("Repaired, closed").count()).toBe(1);
  });

  it("makes a contact and a job with the keyboard alone", async () => {
    const type = (text: string) => office.keyboard.type(text);
    const tabTo = async (name: string) => {
      for (let i = 0; i < 60; i++) {
        await office.keyboard.press("Tab");
        const focused = await office.evaluate(() => {
          const el = document.activeElement as HTMLInputElement;
          return (el.labels?.[0]?.textContent ?? el.getAttribute("aria-label") ?? el.textContent ?? "").trim();
        });
        if (focused.startsWith(name)) return;
      }
      throw new Error(`Tab never reached "${name}"`);
    };
    await office.goto("/jobs");
    await office.getByText("Nandi Example").first().waitFor();
    await tabTo("New job");
    await office.keyboard.press("Enter");
    await tabTo("Contact at the address");
    await type("084 555 0133");
    await office.getByText("New contact for 084 555 0133").waitFor();
    await tabTo("New contact for");
    await office.keyboard.press("Enter");
    await tabTo("Name");
    await type("Aisha Testcase");
    await tabTo("Suburb");
    await type("Seaview");
    await office.keyboard.press("Enter");
    await office.getByText("Aisha Testcase's own address stays as it is.").waitFor();
    expect(await office.getByLabel("Suburb").inputValue()).toBe("Seaview");
    expect(at(office)).toBe("/jobs/new");
    await office.getByRole("option", { name: "Oven" }).first().waitFor({ state: "attached" });
    await tabTo("Appliance");
    await type("Oven");
    await tabTo("Problem");
    await type("Won't heat");
    await tabTo("Save the job");
    await office.keyboard.press("Enter");
    await expect.poll(() => heading(office).textContent()).toMatch(/^AR\d+$/);
    await office.getByText(/AR\d+ is saved/).waitFor();
    expect(at(office)).toMatch(/^\/jobs\/AR\d+$/);
  });

  describe("a new job", () => {
    const shot = async (name: string) => { if (SHOTS) await office.screenshot({ path: `${SHOTS}/newjob-${name}.png`, fullPage: true }); };
    const pick = async (find: string, q: string, name: RegExp) => {
      await office.getByLabel(find, { exact: true }).fill(q);
      await office.getByRole("button", { name }).click();
    };

    it("bills somebody new, keeps what was filled in, and warns about a job that is there already", async () => {
      await office.setViewportSize(PHONE);
      await office.goto("/jobs");
      await office.getByRole("link", { name: "New job" }).click();
      await office.getByRole("button", { name: "Save the job" }).waitFor();
      expect(await flaws(office)).toEqual([]);
      await shot("empty");
      await pick("Contact at the address", "nandi", /^Nandi Example/);
      await expect.poll(() => office.getByLabel("Suburb").inputValue()).toBe("Milkwood");
      await office.getByLabel("Street address").fill("14 Kettle Lane, the cottage");
      await office.getByLabel("Gate code, if there is one").fill("#0000");
      await office.getByRole("combobox", { name: "Partner", exact: true }).selectOption({ label: "SMEG" });
      await office.getByLabel("Partner number").fill("000104");
      expect(await office.getByLabel("Assessment fee").inputValue()).toBe(""); // somebody has to choose
      await office.getByLabel("Assessment fee").selectOption({ label: "None, SMEG warranty" });
      await office.getByRole("combobox", { name: "Appliance" }).selectOption("Oven");
      await office.getByLabel("Problem").fill("The light stays on");

      // A billing contact who isn't there yet. Back leaves only that step.
      await office.getByLabel("Billing contact is the same person").uncheck();
      await office.getByLabel("Billing contact", { exact: true }).fill("Lindiwe Landlord");
      await office.getByRole("button", { name: "New contact for Lindiwe Landlord" }).click();
      await expect.poll(() => heading(office).textContent()).toBe("New billing contact");
      expect(await flaws(office)).toEqual([]);
      await office.goBack();
      await expect.poll(() => office.getByLabel("Problem").inputValue()).toBe("The light stays on");
      await office.getByLabel("Billing contact", { exact: true }).fill("Lindiwe Landlord");
      await office.getByRole("button", { name: "New contact for Lindiwe Landlord" }).click();
      expect(await office.getByLabel("Name").inputValue()).toBe("Lindiwe Landlord");
      await office.getByLabel("WhatsApp number").fill("083 555 0122"); // it is Marguerite's
      await office.getByRole("button", { name: "Save", exact: true }).click();
      await office.getByText(/also belongs to (Marguerite|Peter)/).waitFor();
      expect(await office.getByLabel("Street address").inputValue()).toBe("14 Kettle Lane, the cottage");
      expect(at(office)).toBe("/jobs/new");
      expect(await flaws(office)).toEqual([]);

      await office.getByRole("button", { name: "Save the job" }).click();
      await office.getByText("This may be a job you already have").waitFor();
      await office.getByText("It has the same partner number.").waitFor();
      expect(await flaws(office)).toEqual([]);
      await shot("warned");
      await office.getByLabel("Partner number").fill("000199"); // the same person still has an open job for an oven
      await office.getByRole("button", { name: "Save the job" }).click();
      await office.getByText("It's still open.").first().waitFor();
      await office.getByRole("button", { name: "Save it anyway" }).click();
      await expect.poll(() => heading(office).textContent()).toMatch(/^AR900\d\d$/);
      await office.getByText("14 Kettle Lane, the cottage, Milkwood").first().waitFor();
      await office.getByRole("link", { name: "Lindiwe Landlord" }).waitFor();
      await office.getByText("None, SMEG warranty").waitFor();
      await office.goto(`/people/${contact.id}`);
      await office.getByText("14 Kettle Lane, Unit 4 of the Long Name Gardens, Milkwood").first().waitFor();
      expect(await office.locator("dl").getByText("the cottage").count()).toBe(0);
    });

    it("for another appliance starts with the people and the address of the first", async () => {
      await office.goto(`/jobs/AR${paid.number}`);
      await office.getByRole("link", { name: "Same address, another appliance" }).click();
      await office.getByText(`Another appliance at the address of AR${paid.number}`).waitFor();
      expect(await office.getByLabel("Street address").inputValue()).toBe("14 Kettle Lane, Unit 4 of the Long Name Gardens");
      expect(await office.getByLabel("Gate code, if there is one").inputValue()).toBe("#4321");
      expect(await office.getByLabel("Billing contact is the same person").isChecked()).toBe(false);
      expect(await office.getByLabel("Assessment fee").inputValue()).toBe("client");
      await office.getByRole("combobox", { name: "Appliance" }).selectOption("Dishwasher");
      await office.getByLabel("Problem").fill("Leaves the plates wet");
      await office.getByRole("button", { name: "Save the job" }).click();
      await expect.poll(() => heading(office).textContent()).toMatch(/^AR900\d\d$/);
      expect(at(office)).not.toBe(`/jobs/AR${paid.number}`);
      await office.getByRole("link", { name: "Marguerite van der Voorbeeld-Placeholder" }).waitFor();
    });

    it("has no box to paste into while no service is connected", async () => {
      await office.goto("/jobs/new");
      await office.getByRole("button", { name: "Save the job" }).waitFor();
      await office.waitForLoadState("networkidle");
      expect(await office.getByLabel("Email, WhatsApp or phone note").count()).toBe(0);
    });

    it("fills in the form from a pasted message, marks what it filled in, and saves only when a person does", async () => {
      // The part is off in the app as it ships, so this stands in for the server's two answers.
      const nobody = { name: null, phone: null, street: null, suburb: null, gateCode: null, billingName: null, billingPhone: null, partnerId: null, partnerReference: null, applianceType: null, brand: null, model: null, serialNumber: null, problem: null, fee: null, customers: [], payers: [] };
      let answer: object | null = null;
      await office.route("**/api/job-reader", (r) => r.fulfill({ json: { on: true } }));
      await office.route("**/api/job-reader/read", (r) => (answer ? r.fulfill({ json: { ...nobody, ...answer } }) : r.fulfill({ status: 502, json: { error: "reader_failed" } })));
      const paste = async (text: string, next: object | null) => {
        answer = next;
        await office.getByLabel("Email, WhatsApp or phone note").fill(text);
        await office.getByRole("button", { name: "Fill in the job" }).click();
      };
      const field = (name: string) => office.getByLabel(name).first();
      try {
        await office.goto("/jobs/new");
        await office.getByLabel("Email, WhatsApp or phone note").waitFor();
        expect(await flaws(office)).toEqual([]);
        await field("Gate code").fill("#77");

        await paste("The oven at Nandi's", null);
        await office.getByText("Couldn't read the message. Try again, or fill in the form yourself.").waitFor();
        expect(await field("Gate code").inputValue()).toBe("#77");

        // A tenant who is new, and an agent who pays.
        await paste("The fridge at 18 Acorn Street, Milkwood is not cold.", { name: "Zanele Pretend", phone: "071 555 0123", street: "18 Acorn Street", suburb: "Milkwood", billingName: "Milkwood Property Managers", applianceType: "Fridge / freezer", brand: "Defy", problem: "Not cold", fee: "client" });
        await office.getByText("Check every field before you save.").waitFor();
        expect(await field("Street address").inputValue()).toBe("18 Acorn Street");
        expect(await field("Problem").inputValue()).toBe("Not cold");
        expect(await office.getByRole("combobox", { name: /^Appliance/ }).inputValue()).toBe("Fridge / freezer");
        expect(await office.getByLabel("Billing contact is the same person").isChecked()).toBe(false);
        expect(await field("Model").inputValue()).toBe("");
        expect(await field("Gate code").inputValue()).toBe("#77"); // a person typed it, and the message says nothing of it
        const marks = () => office.locator("form .from").count();
        expect(await marks()).toBe(5); // the address, the appliance, the make, the problem and the fee
        await field("Problem").fill("Not cold, and noisy");
        expect(await marks()).toBe(4);
        await office.setViewportSize({ width: 1280, height: 900 });
        expect(await flaws(office)).toEqual([]);
        await shot("read-wide");
        await office.setViewportSize(PHONE);
        expect(await flaws(office)).toEqual([]);
        await shot("read-phone");

        // Nobody has the number, so the person is added with what the message says.
        await office.getByText("No contact has this number yet.").waitFor();
        await office.getByRole("button", { name: "New contact from the message" }).first().click();
        await expect.poll(() => heading(office).textContent()).toBe("New contact at the address");
        expect(await office.getByLabel("Name").inputValue()).toBe("Zanele Pretend");
        expect(await office.getByLabel("WhatsApp number").inputValue()).toBe("071 555 0123");
        expect(await office.getByLabel("Street address").inputValue()).toBe("18 Acorn Street");
        await office.getByRole("button", { name: "Save", exact: true }).click();
        await expect.poll(() => field("Problem").inputValue()).toBe("Not cold, and noisy");
        expect(await field("Street address").inputValue()).toBe("18 Acorn Street");
        expect(await office.getByText("No contact has this number yet.").count()).toBe(0);

        // Another message takes away what the first one filled in, and finds somebody by the number.
        const known = await (await office.request.get(`${new URL(office.url()).origin}/api/contacts/${contact.id}`)).json();
        await paste("Nandi called about the hob", { name: "Nandi", phone: "082 123 4567", applianceType: "Hob", problem: "Doesn't light", customers: [known] });
        await office.getByText("Found by the phone number. The message says Nandi.").waitFor();
        expect(await field("Suburb").inputValue()).toBe("Milkwood");
        expect(await field("Street address").inputValue()).toContain("14 Kettle Lane");
        expect(await office.getByRole("combobox", { name: /^Make/ }).inputValue()).toBe("");
        expect(await office.getByLabel("Billing contact is the same person").isChecked()).toBe(true);
        expect(await flaws(office)).toEqual([]);
        await shot("read-known");
        await office.getByRole("button", { name: "Save the job" }).click();
        await expect.poll(() => heading(office).textContent()).toMatch(/^AR900\d\d$/);
        await office.getByText("Doesn't light").first().waitFor();
        await office.getByRole("link", { name: "Nandi Example" }).first().waitFor();
      } finally {
        await office.unroute("**/api/job-reader");
        await office.unroute("**/api/job-reader/read");
      }
    });

    it("the warranty goes with the partner, also when the job is changed later", async () => {
      await office.goto(`/jobs/AR${paid.number}`);
      await office.getByRole("button", { name: "Edit the people" }).click();
      await office.getByRole("combobox", { name: "Partner", exact: true }).selectOption({ label: "Azoza" });
      expect(await office.getByLabel("Assessment fee").inputValue()).toBe("");
      expect(await office.getByRole("option", { name: "None, SMEG warranty" }).isDisabled()).toBe(true);
      await office.getByRole("combobox", { name: "Partner", exact: true }).selectOption({ label: "SMEG" });
      await office.getByLabel("Assessment fee").selectOption({ label: "None, SMEG warranty" });
      expect(await flaws(office)).toEqual([]);
      await office.getByRole("button", { name: "Cancel", exact: true }).click();
    });
  });

  it("shows a contact from Bigin with its company, and leaves changing it to Bigin", async () => {
    await office.goto("/people/copied");
    await office.getByText("Check this number").waitFor();
    expect(await office.getByRole("button", { name: "Edit" }).count()).toBe(0);
    expect(await office.locator('a[href^="tel:"]').count()).toBe(1);
    await office.getByRole("link", { name: "Milkwood Rentals" }).click();
    await expect.poll(() => heading(office).textContent()).toBe("Milkwood Rentals");
    await office.getByRole("link", { name: /^Peter Sample/ }).first().click();
    await expect.poll(() => at(office)).toBe("/people/copied");
  });

  it("leaves changing a job from Bigin to Bigin, until somebody works on it here", async () => {
    await office.goto("/jobs/AR502");
    await office.getByText("This job comes from Bigin").waitFor();
    await office.getByText("Old Hand, done").waitFor();
    for (const name of ["Move by hand", "Take off", "Add a part", "Edit the problem", "Edit the people", "Edit the appliance", "Move"]) expect([name, await office.getByRole("button", { name, exact: true }).count()]).toEqual([name, 0]);
    office.once("dialog", (d) => d.accept());
    await office.getByRole("button", { name: "Work on this job here" }).click();
    for (const name of ["Move by hand", "Take off", "Add a part", "Edit the problem", "Edit the people", "Edit the appliance", "Move"]) await office.getByRole("button", { name, exact: true }).waitFor();
    expect(await office.getByText("This job comes from Bigin").count()).toBe(0);
    // The visit gets a technician of ours, and only a day.
    await office.getByRole("button", { name: "Move", exact: true }).click();
    await expect.poll(() => office.getByLabel("Technician").inputValue()).not.toBe("copy");
    expect(await flaws(office)).toEqual([]);
  });

  it("finds a contact, and takes a number to a new one, without either in the address or the tab's name", async () => {
    await office.goto("/people");
    await office.getByLabel("Find a contact").fill("nandi");
    await office.getByRole("link", { name: /^Nandi Example/ }).click();
    await expect.poll(() => heading(office).textContent()).toBe("Nandi Example");
    expect(await office.title()).toBe("Contact · Happy Appliances");
    await office.goBack();
    await office.getByRole("link", { name: /^Nandi Example/ }).waitFor();
    expect([at(office), await office.getByLabel("Find a contact").inputValue()]).toEqual(["/people", "nandi"]);
    await office.getByLabel("Find a contact").fill("082 555 0199");
    await office.getByRole("link", { name: "New contact for 082 555 0199" }).click();
    expect(at(office)).toBe("/people/new");
    expect(await office.getByLabel("WhatsApp number").inputValue()).toBe("082 555 0199");
  });

  it("keeps companies with their contacts, and takes a contact out again", async () => {
    const shot = async (name: string) => { if (SHOTS) await office.screenshot({ path: `${SHOTS}/people-${name}.png`, fullPage: true }); };
    await office.goto("/people");
    await office.getByRole("link", { name: /^Nandi Example/ }).waitFor();
    await shot("contacts");
    await office.getByRole("button", { name: /^Companies/ }).click();
    await office.getByLabel("Find a company").fill("Seaview Lettings");
    await office.getByText("No matching company.").waitFor();
    await office.getByRole("link", { name: "New company for Seaview Lettings" }).click();
    expect(await office.getByLabel("Company name").inputValue()).toBe("Seaview Lettings");
    await office.getByLabel("Email for quotes and invoices").fill("quotes@seaview.example");
    await office.getByLabel("Notes").fill("Quote before every repair");
    await office.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(() => heading(office).textContent()).toBe("Seaview Lettings");
    expect(await office.title()).toBe("Company · Happy Appliances");

    await office.getByRole("button", { name: "+ New contact at this company" }).click();
    await office.getByText("Take out of this company").waitFor();
    expect(await flaws(office)).toEqual([]);
    await office.getByLabel("Name").fill("Anele Testcase");
    await office.getByLabel("WhatsApp number").fill("084 555 0103");
    await office.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(() => heading(office).textContent()).toBe("Anele Testcase");
    const anele = at(office).split("/").pop()!;
    await send(office, "POST", "/jobs", { customerId: contact.id, payerId: anele, serviceAddress: { line: "9 Kettle Lane", suburb: "Milkwood" }, appliance: { type: "Oven" }, reportedFault: "Cold" });
    await office.getByRole("link", { name: "Seaview Lettings" }).click();
    await office.getByText("Anele Testcase, 9 Kettle Lane, Milkwood").waitFor();
    await office.getByText("Billing", { exact: true }).waitFor();
    expect(await flaws(office)).toEqual([]);
    await shot("company");

    // Out of the company, and back in through the search.
    await office.getByRole("link", { name: /^Anele Testcase/ }).first().click();
    await office.getByRole("button", { name: "Edit" }).click();
    await office.getByRole("button", { name: "Take out of this company" }).click();
    await office.getByRole("button", { name: "Save", exact: true }).click();
    await office.getByText("Not linked to a company").waitFor();
    await office.getByRole("button", { name: "Edit" }).click();
    await office.getByLabel("Company, if there is one").fill("seaview");
    await office.getByRole("button", { name: "Seaview Lettings" }).click();
    await office.getByRole("button", { name: "Save", exact: true }).click();
    await office.getByRole("link", { name: "Seaview Lettings" }).waitFor();
    await office.getByText("History").click();
    await office.getByText("Company: Seaview Lettings → not set").waitFor();
    expect(await flaws(office)).toEqual([]);
    await shot("contact");

    // A contact with a job can't be deleted.
    office.once("dialog", (d) => d.accept());
    await office.getByRole("button", { name: "Delete" }).click();
    await office.getByText("This one is on a job, so it can't be deleted.").waitFor();
  });

  it("merges a contact that is there twice, and moves the jobs", async () => {
    const twin = (await send(office, "POST", "/contacts", { kind: "person", name: "A. Testcase", phones: ["071 555 0104"], notes: "Call after four" })).contact;
    await send(office, "POST", "/jobs", { customerId: twin.id, serviceAddress: { line: "7 Protea Close", suburb: "Milkwood" }, appliance: { type: "Hob" }, reportedFault: "Clicks" });
    await office.goto("/people");
    await office.getByLabel("Find a contact").fill("Anele");
    await office.getByRole("link", { name: /^Anele Testcase/ }).click();
    await office.getByRole("link", { name: "Merge with another one" }).click();
    await office.getByLabel("Find the other one").fill("testcase");
    await office.getByRole("button", { name: /^A. Testcase/ }).click();
    await office.getByText("Choose what to keep").waitFor();
    for (const size of [PHONE, COMPUTER]) {
      await office.setViewportSize(size);
      expect(await flaws(office)).toEqual([]);
    }
    if (SHOTS) await office.screenshot({ path: `${SHOTS}/people-merge.png`, fullPage: true });
    office.once("dialog", (d) => d.accept());
    await office.getByRole("button", { name: "Merge them" }).click();
    await expect.poll(() => heading(office).textContent()).toBe("Anele Testcase");
    await office.getByText("7 Protea Close, Milkwood").waitFor();
    await office.getByRole("link", { name: "071 555 0104" }).waitFor();
    await office.getByText("Call after four").first().waitFor();
    const { status } = await office.request.get(`${ORIGIN}/api/contacts/${twin.id}`).then((r) => ({ status: r.status() }));
    expect(status).toBe(404);
  });

  it("saves a contact without a number, and one with an odd number once asked", async () => {
    await office.goto("/people/new");
    await office.getByLabel("Name").fill("Lindiwe Demo");
    await office.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(() => heading(office).textContent()).toBe("Lindiwe Demo");
    await office.getByRole("button", { name: "Edit" }).click();
    await office.getByLabel("WhatsApp number").fill("20 7946 0958");
    await office.getByRole("button", { name: "Save", exact: true }).click();
    await office.getByText("Check it, or save it as it is.").waitFor();
    expect(await flaws(office)).toEqual([]);
    await office.getByRole("button", { name: "Save it as it is" }).click();
    await office.getByText("Check this number").waitFor();
  });

  it("opens Settings and Users from the menu, and only for the owner", async () => {
    await office.goto("/jobs");
    await office.getByRole("button", { name: "Menu" }).click();
    expect(await flaws(office)).toEqual([]);
    if (SHOTS) await office.screenshot({ path: `${SHOTS}/menu.png` });
    await office.getByRole("link", { name: "Users" }).click();
    await expect.poll(() => at(office)).toBe("/users");
    expect(await office.getByRole("link", { name: "Settings" }).count()).toBe(0); // the menu closed
    await technician.goto("/my-day");
    await technician.getByRole("button", { name: "Menu" }).click();
    expect(await technician.locator("#menu a").count()).toBe(0);
    await technician.getByRole("button", { name: "Sign out" }).waitFor();
  });

  it("says so when there is no connection, and tries again", async () => {
    await office.goto("/parts");
    await office.getByText("was due").waitFor();
    await office.context().setOffline(true);
    await office.getByRole("link", { name: "Jobs", exact: true }).click();
    await office.getByText("Couldn't load the jobs. There is no connection.").waitFor();
    expect(await flaws(office)).toEqual([]);
    await office.context().setOffline(false);
    await office.getByRole("button", { name: "Try again" }).click();
    await office.getByText("Nandi Example").first().waitFor();
  });

  describe("closing a job", () => {
    it("takes the ones that are in the claim together, and leaves the rest", async () => {
      await office.setViewportSize(PHONE);
      await office.emulateMedia({ colorScheme: "light" });
      await office.goto("/jobs?status=To+submit+to+SMEG");
      const [first, second, third] = claim.map((c) => `AR${c.number}`);
      await office.getByLabel(`Tick ${first}`).check();
      await office.getByLabel(`Tick ${second}`).check();
      expect(await flaws(office)).toEqual([]);
      if (SHOTS) await office.screenshot({ path: `${SHOTS}/claim-ticked.png`, fullPage: true });
      const [file] = await Promise.all([office.waitForEvent("download"), office.getByRole("link", { name: "Download the whole list for Excel" }).click()]);
      expect(file.suggestedFilename()).toMatch(/^smeg-claim-\d{4}-\d{2}-\d{2}\.xlsx$/);
      office.once("dialog", (d) => d.accept());
      await office.getByRole("button", { name: "In the claim, close these 2" }).click();
      await expect.poll(() => office.getByText(first!).count()).toBe(0);
      expect([await office.getByText(second!).count(), await office.getByText(third!).count()]).toEqual([0, 1]);
      await office.getByRole("button", { name: `${third} is in the claim, close it` }).click();
      await office.getByText("No jobs here.").waitFor();
      expect((await send(office, "GET", "/jobs?status=Closed&q=0003")).jobs).toHaveLength(3);
    });

    it("asks why a closed job is opened again, and warns before a warranty job skips the claim", async () => {
      await office.goto(`/jobs/AR${claim[0]!.number}`);
      await office.getByRole("button", { name: "Open it again" }).click();
      await office.getByLabel("Move to").selectOption("To check");
      await office.getByLabel("Why is it opened again?").fill("The claim came back");
      await office.getByRole("button", { name: "Move the job" }).click();
      await office.getByRole("button", { name: "Move by hand" }).click();
      await office.getByLabel("Move to").selectOption("Closed");
      await office.getByText("This closes the job without the monthly claim.").waitFor();
      expect(await flaws(office)).toEqual([]);
    });

    it("holds the numbers from Zoho Books", async () => {
      await office.goto(`/jobs/AR${paid.number}`);
      await office.getByRole("button", { name: "Add a number" }).click();
      await office.getByLabel("What it is").selectOption("Invoice");
      await office.getByLabel("Number", { exact: true }).fill("INV-000");
      expect(await flaws(office)).toEqual([]);
      if (SHOTS) await office.screenshot({ path: `${SHOTS}/books-form.png`, fullPage: true });
      await office.getByRole("button", { name: "Add", exact: true }).click();
      await office.getByRole("button", { name: "Remove invoice INV-000" }).waitFor();
      expect(await flaws(office)).toEqual([]);
    });
  });

  describe("the parts of a job", () => {
    let job: { id: string; number: number };
    const part = (page: Page, name: string) => page.locator("li.part").filter({ hasText: name });
    beforeAll(async () => {
      job = await send(office, "POST", "/jobs", {
        customerId: contact.id, serviceAddress: { line: "14 Kettle Lane", suburb: "Milkwood" }, warranty: false, feeBeforeVisit: false, appliance: { type: "Oven" }, reportedFault: "Trips when it is hot",
      });
      await office.setViewportSize(PHONE);
      await office.emulateMedia({ colorScheme: "light" });
    });

    it("are listed on the job, and moved along together on the Parts screen", async () => {
      await office.goto(`/jobs/AR${job.number}`);
      for (const [name, number] of [["Fan motor", "DEMO-1103"], ["Thermostat", ""]] as const) {
        await office.getByRole("button", { name: "Add a part" }).click();
        await office.getByLabel("Part", { exact: true }).fill(name);
        await office.getByLabel("Part number, if you know it").fill(number);
        await office.getByRole("button", { name: "Add the part" }).click();
        await part(office, name).waitFor();
      }

      await office.goto("/parts");
      await office.getByRole("button", { name: /^Needed/ }).click();
      await expect.poll(() => at(office)).toBe("/parts?status=Needed");
      await part(office, "Fan motor").getByRole("button", { name: "Mark all 2 of this job" }).click();
      await office.getByText("No parts in this step.").waitFor();
      await office.getByRole("button", { name: /^Quoted/ }).click();
      await part(office, "Thermostat").getByRole("button", { name: "Already ordered" }).click();
      await office.getByLabel("The other part of this job is on the same order").waitFor();
      await office.getByLabel("Supplier").fill("Demo Supplies");
      await office.getByLabel("Expected").fill("2099-01-09");
      expect(await flaws(office)).toEqual([]);
      if (SHOTS) await office.screenshot({ path: `${SHOTS}/parts-order.png`, fullPage: true });
      await office.getByRole("button", { name: "Mark as ordered" }).click();
      await office.getByText("No parts in this step.").waitFor();
    });

    it("say when all of them are here, and lead to the message for the client", async () => {
      await office.goto("/parts?status=Ordered");
      await part(office, "Fan motor").getByRole("button", { name: "Mark as arrived" }).click();
      await expect.poll(() => part(office, "Fan motor").count()).toBe(0);
      expect(await office.getByRole("link", { name: "Write the message" }).count()).toBe(0); // the other one is still on its way
      await part(office, "Thermostat").getByRole("button", { name: "Mark as arrived" }).click();
      await office.getByText(`All parts for AR${job.number} are here.`).waitFor();
      expect(await flaws(office)).toEqual([]);
      if (SHOTS) await office.screenshot({ path: `${SHOTS}/parts-all-here.png`, fullPage: true });
      await office.getByRole("link", { name: "Write the message" }).click();
      await office.getByText("good news, the parts for your oven are here").waitFor();
    });

    it("go back to needed when it's the wrong one, with what was wrong", async () => {
      await office.goto(`/jobs/AR${job.number}`);
      await office.getByText("All parts for this job are here.").waitFor();
      await part(office, "Thermostat").getByRole("button", { name: "It's the wrong part" }).click();
      await office.getByLabel("What was wrong with it?").fill("For the older model");
      expect(await flaws(office)).toEqual([]);
      await office.getByRole("button", { name: "It's the wrong part" }).last().click();
      await office.getByText("The wrong part came before: For the older model").waitFor();
      expect(await office.getByText("All parts for this job are here.").count()).toBe(0);
      expect(await flaws(office)).toEqual([]);
      if (SHOTS) await office.screenshot({ path: `${SHOTS}/parts-wrong.png`, fullPage: true });

      // A mistake goes a step back, or off the list.
      await part(office, "Fan motor").getByRole("button", { name: "Change" }).click();
      if (SHOTS) await office.screenshot({ path: `${SHOTS}/parts-change.png`, fullPage: true });
      await office.getByRole("button", { name: "Back to ordered" }).click();
      await part(office, "Fan motor").getByRole("button", { name: "Mark as arrived" }).waitFor();
      await part(office, "Thermostat").getByRole("button", { name: "Change" }).click();
      office.once("dialog", (d) => d.accept());
      await office.getByRole("button", { name: "Remove this part" }).click();
      await expect.poll(() => part(office, "Thermostat").count()).toBe(0);
    });
  });

  describe("a visit report", () => {
    const reports = async (job: { id: string }) =>
      (await send(office, "GET", `/jobs/${job.id}/visits`)).filter((v: any) => v.status === "Done").map((v: any) => [v.closeOut.result, v.closeOut.workNotes]);
    let themba: { id: string };
    let page: Page;
    let jobs: { id: string; number: number; visit: string }[];
    beforeAll(async () => {
      themba = (await send(office, "GET", "/technicians")).find((t: any) => t.name === "Themba Technician");
      jobs = [];
      for (const fault of ["Report one", "Report two", "Report three"]) {
        const job = await send(office, "POST", "/jobs", {
          customerId: contact.id, serviceAddress: { line: "14 Kettle Lane", suburb: "Milkwood" }, warranty: false, feeBeforeVisit: false, appliance: { type: "Oven", brand: "SMEG", model: "OV-1" }, reportedFault: fault,
        });
        jobs.push({ ...job, visit: (await send(office, "POST", `/jobs/${job.id}/visits`, { technicianId: themba.id, date: TODAY })).id });
      }
      page = await signIn(app, "themba@example.co.za", { viewport: PHONE });
      page.on("pageerror", (e) => broken.push(e.message));
    }, 60_000);
    const write = async (visit: string, words: string) => {
      await page.goto(`/visits/${visit}/finish`);
      await page.getByLabel("What was wrong").fill(words);
    };

    it("asks for what is missing, and offers the message once it is finished", async () => {
      const [job] = jobs;
      await page.goto("/my-day");
      await page.locator(".day-stop", { hasText: "Report one" }).getByRole("link", { name: "Start the visit" }).click();
      const save = page.getByRole("button", { name: "Save the visit" });
      await save.click();
      await page.getByText("Choose Finished or Not finished.").waitFor();
      await page.getByLabel("Not finished").check();
      await save.click();
      await page.getByText("Write what was wrong and what you did.").waitFor();
      await page.getByLabel("What was wrong").fill("Replaced the element.");
      await save.click();
      await page.getByText("List at least one part.").waitFor();
      expect(await flaws(page)).toEqual([]);
      await page.getByLabel("Finished", { exact: true }).check();
      await page.getByLabel("Serial number").fill("sn-77");
      await save.click();
      await page.getByText("This report is in, and the office can see it.").waitFor();
      expect(await flaws(page)).toEqual([]);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/report-is-in.png`, fullPage: true });
      await page.getByRole("link", { name: "Job finished message" }).click();
      await expect.poll(() => page.locator("textarea").inputValue()).toContain("Replaced the element.");
      expect(await kept(page)).toEqual([]);
      expect(await reports(job!)).toEqual([["Finished", "Replaced the element."]]);
      expect((await send(office, "GET", `/jobs/${job!.id}`)).appliance).toMatchObject({ model: "OV-1", serialNumber: "SN-77" });
    });

    it("stays on the phone when the signal drops, and goes by itself once", async () => {
      const job = jobs[1]!;
      await write(job.visit, "Needs a hinge.");
      await page.getByLabel("Not finished").check();
      await page.getByLabel("Part", { exact: true }).fill("Hinge"); // saved too, without tapping Add
      await page.context().setOffline(true);
      await page.getByRole("button", { name: "Save the visit" }).click();
      await page.getByText("Not sent yet, it's kept on this phone.").waitFor();
      expect(await flaws(page)).toEqual([]);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/report-not-sent.png`, fullPage: true });
      await page.getByRole("button", { name: "Try again" }).click();
      await page.getByText("Not sent yet, it's kept on this phone.").waitFor();

      // Nothing about the client is kept with it.
      const [stored] = await kept(page);
      expect(stored).toContain("Needs a hinge.");
      expect(stored).not.toMatch(/Nandi|Kettle|0825550101|825550101|AR\d/);

      // On another screen it still says so.
      await page.getByRole("link", { name: "My jobs", exact: true }).click();
      await page.getByText("A visit report isn't sent yet.").waitFor();
      expect(await flaws(page)).toEqual([]);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/report-not-sent-elsewhere.png`, fullPage: true });
      await page.context().setOffline(false);
      await page.getByText("A visit report isn't sent yet.").waitFor({ state: "detached" });
      expect(await kept(page)).toEqual([]);
      expect(await reports(job)).toEqual([["Parts needed", "Needs a hinge."]]);
    });

    it("is saved once when the answer is what got lost, also after closing the app", async () => {
      const job = jobs[2]!;
      await write(job.visit, "Nobody opened.");
      await page.getByLabel("Not finished").check();
      await page.getByLabel("Why not?").selectOption("Nobody home");
      // The server gets it, and the phone never hears that it did.
      await page.route("**/close-out", async (route) => { await route.fetch(); await route.abort(); });
      await page.getByRole("button", { name: "Save the visit" }).click();
      await page.getByText("Not sent yet, it's kept on this phone.").waitFor();
      await page.unroute("**/close-out");
      const again = await page.context().newPage(); // as after closing and opening the app
      await page.close();
      page = again;
      await page.goto("/my-day");
      await page.getByText("Your report is sent, the office can see it").waitFor();
      expect(await kept(page)).toEqual([]);
      expect(await reports(job)).toEqual([["Nobody home", "Nobody opened."]]);
      expect((await send(office, "GET", `/jobs/${job.id}`)).labels).toEqual([]);
    });

    it("still arrives after the office took the visit off, and the office is told to look", async () => {
      const job = jobs[2]!; // nobody was home, so it is booked again
      const visit = (await send(office, "POST", `/jobs/${job.id}/visits`, { technicianId: themba.id, date: TODAY })).id;
      await write(visit, "Cleaned the filter.");
      await page.getByLabel("Finished", { exact: true }).check();
      await send(office, "DELETE", `/visits/${visit}`);
      await page.goto("/my-day");
      await page.getByRole("link", { name: "Go on with it" }).click();
      await page.getByText("It isn't there, or it isn't one of yours.").waitFor();
      expect(await flaws(page)).toEqual([]);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/report-visit-gone.png`, fullPage: true });
      await page.getByRole("button", { name: "Save the visit" }).click();
      await page.getByText("This report is in, and the office can see it.").waitFor();
      expect(await reports(job)).toContainEqual(["Finished", "Cleaned the filter."]);

      await office.goto(`/jobs/AR${job.number}`);
      await office.getByText("came in after the visit was taken off").waitFor();
      expect(await flaws(office)).toEqual([]);
      if (SHOTS) await office.screenshot({ path: `${SHOTS}/report-look-at-it.png`, fullPage: true });
      await office.getByRole("button", { name: "I've looked at it" }).click();
      await office.getByText("came in after the visit was taken off").waitFor({ state: "detached" });
    });

    it("that isn't sent survives a sign-in that ran out, isn't there for somebody else, and is asked about when signing out", async () => {
      const visit = (await send(office, "POST", `/jobs/${jobs[2]!.id}/visits`, { technicianId: themba.id, date: TODAY })).id;
      await write(visit, "Half a report");
      await page.context().clearCookies();
      await page.reload();
      const as = async (email: string) => {
        await page.getByLabel("Email").fill(email);
        const code = app.nextCode(email);
        await page.getByRole("button", { name: "Email me a sign-in code" }).click();
        await page.getByLabel("Code").fill(await code());
        await page.getByRole("button", { name: "Sign in" }).click();
        await page.locator("#main h1").waitFor();
      };
      await as("tumi@example.co.za");
      await page.getByText("It isn't there, or it isn't one of yours.").waitFor();
      expect(await page.content()).not.toContain("Half a report");
      await page.getByRole("button", { name: "Menu" }).click();
      await page.getByRole("button", { name: "Sign out" }).click(); // Tumi has nothing unsent, so nothing is asked
      await as("themba@example.co.za");
      await page.getByRole("link", { name: "Go on with the report" }).click();
      await expect.poll(() => page.getByLabel("What was wrong").inputValue()).toBe("Half a report");

      const signOut = async (answer: "accept" | "dismiss") => {
        const asked = page.waitForEvent("dialog").then(async (d) => { const words = d.message(); await d[answer](); return words; });
        await page.getByRole("button", { name: "Menu" }).click();
        await page.getByRole("button", { name: "Sign out" }).click();
        return asked;
      };
      expect(await signOut("dismiss")).toBe("You have a visit report that isn't sent yet. Signing out deletes it from this phone. Sign out anyway?");
      expect(await kept(page)).toHaveLength(1);
      await page.reload();
      await signOut("accept");
      await page.getByLabel("Email").waitFor();
      expect(await kept(page)).toEqual([]);
      await page.context().close();
    });

    it("can be corrected by the office", async () => {
      const job = jobs[1]!;
      await office.setViewportSize(PHONE);
      await office.goto(`/jobs/AR${job.number}`);
      await office.getByRole("link", { name: "Correct the report" }).click();
      await expect.poll(() => office.getByLabel("What was wrong").inputValue()).toBe("Needs a hinge.");
      await office.getByText("Hinge", { exact: true }).waitFor();
      expect(await flaws(office)).toEqual([]);
      if (SHOTS) await office.screenshot({ path: `${SHOTS}/report-correct.png`, fullPage: true });
      await office.getByLabel("Why not?").selectOption("Can't be repaired");
      await office.getByRole("button", { name: "Save the report" }).click();
      await expect.poll(() => heading(office).textContent()).toBe(`AR${job.number}`);
      await office.locator("#visits").getByText("Can't be repaired").waitFor();
      await office.getByText("History").click();
      await office.getByText("Result: Parts needed → Can't be repaired").waitFor();
    });
  });

  describe("photos", () => {
    let phone: Page;
    let themba: { id: string };
    let asks: { id: string; number: number }; // a job whose partner asks for the release form
    let visit: { id: string };
    const DEVICE = { viewport: PHONE, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
    beforeAll(async () => {
      themba = (await send(office, "GET", "/technicians")).find((t: any) => t.name === "Themba Technician");
      asks = await send(office, "POST", "/jobs", {
        customerId: contact.id, serviceAddress: { line: "14 Kettle Lane", suburb: "Milkwood" }, warranty: false, feeBeforeVisit: false, partnerId: "azoza", partnerReference: "000206", appliance: { type: "Washing machine" }, reportedFault: "Drips",
      });
      visit = await send(office, "POST", `/jobs/${asks.id}/visits`, { technicianId: themba.id, date: TODAY });
      phone = await signIn(app, "themba@example.co.za", DEVICE);
      phone.on("pageerror", (e) => broken.push(e.message));
      phone.on("console", (m) => { if (/content security policy/i.test(m.text())) broken.push(m.text()); });
    }, 60_000);

    /** A photo as a phone takes it, 12 megapixels, of a plate that fills a third of it. */
    const picture = async (words: string) => ({
      name: "photo.png", mimeType: "image/png",
      buffer: Buffer.from(
        await phone.evaluate((words) => {
          const canvas = Object.assign(document.createElement("canvas"), { width: 4032, height: 3024 });
          const pen = canvas.getContext("2d")!;
          pen.fillStyle = "#8d9799";
          pen.fillRect(0, 0, 4032, 3024);
          pen.fillStyle = "#e9ebe8";
          pen.fillRect(1300, 1050, 1430, 920);
          pen.fillStyle = "#1b2122";
          pen.font = "56px monospace";
          words.split("\n").forEach((line, i) => pen.fillText(line, 1360, 1160 + i * 90));
          return canvas.toDataURL("image/png").split(",")[1]!;
        }, words),
        "base64",
      ),
    });
    const PLATE = "DEMO APPLIANCES\nMOD OV-DEMO60B8\nS/N 0008 5OS1 I1l7 260\n230V 50Hz 2100W\nPNC 000 111 222";
    const add = async (page: Page, button: string, words = PLATE) => page.getByLabel(button, { exact: true }).setInputFiles(await picture(words));
    const photos = (): Promise<{ id: string; kind: string; by: string }[]> => send(office, "GET", `/jobs/${asks.id}/photos`);
    const shot = async (page: Page, name: string) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/photos-${name}.png`, fullPage: true }); };

    it("the rating plate and the release form have their own place in the report, and the print stays readable", async () => {
      await phone.goto(`/visits/${visit.id}/finish`);
      await phone.getByText("Add release form photo").waitFor();
      expect(await flaws(phone)).toEqual([]);
      await shot(phone, "empty");
      await add(phone, "Add rating plate photo");
      const plate = phone.getByRole("button", { name: "Rating plate", exact: true });
      await plate.waitFor();
      await add(phone, "Add fault photo", "Burnt wire");
      await phone.getByRole("button", { name: "Fault", exact: true }).waitFor();
      expect((await photos()).map((p) => [p.kind, p.by])).toEqual([["fault", "Themba Technician"], ["plate", "Themba Technician"]]);
      expect(await flaws(phone)).toEqual([]);
      await shot(phone, "report");

      await plate.click();
      const picture = phone.getByRole("img", { name: "Rating plate" });
      await expect.poll(() => picture.evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight])).toEqual([2000, 1500]);
      expect(await flaws(phone)).toEqual([]);
      if (SHOTS) await phone.screenshot({ path: `${SHOTS}/photos-open.png` });
      await phone.getByRole("button", { name: "Make it larger" }).click();
      expect(await picture.evaluate((img) => img.getBoundingClientRect().width)).toBe(2000);
      // What was tapped, the middle, is in the middle.
      const [left, right] = await phone.locator(".picture").evaluate((box) => [box.scrollLeft, box.scrollWidth - box.clientWidth - box.scrollLeft]);
      expect(Math.abs(left! - right!)).toBeLessThan(4);
      expect(await flaws(phone)).toEqual([]);
      if (SHOTS) await phone.screenshot({ path: `${SHOTS}/photos-larger.png` });
      await phone.keyboard.press("Escape");
      await picture.waitFor({ state: "detached" });
    });

    it("a newer plate goes before the old one, and one that was taken by mistake can go", async () => {
      await phone.goto(`/jobs/AR${asks.number}`);
      await phone.getByRole("button", { name: "Rating plate", exact: true }).click();
      await phone.getByLabel("Add a newer one").setInputFiles(await picture("SECOND PLATE"));
      await expect.poll(async () => (await photos()).filter((p) => p.kind === "plate").length).toBe(2);
      await phone.getByText("Sending…").waitFor({ state: "detached" });
      await phone.getByRole("button", { name: "Rating plate", exact: true }).click();
      await phone.getByText("2 photos of this, the last one first").waitFor();
      expect(await flaws(phone)).toEqual([]);
      if (SHOTS) await phone.screenshot({ path: `${SHOTS}/photos-two-plates.png` });
      phone.once("dialog", (d) => d.accept());
      await phone.getByRole("button", { name: "Remove this photo" }).click();
      await phone.getByText("The photo is removed").waitFor();
      expect((await photos()).filter((p) => p.kind === "plate")).toHaveLength(1);
      expect(await flaws(phone)).toEqual([]);
      await shot(phone, "job");
    });

    it("that doesn't go says so on every screen, asks before leaving, and is added once with Try again", async () => {
      const before = (await photos()).length;
      await phone.goto(`/visits/${visit.id}/finish`);
      const file = await picture("Signed");
      // The server gets it, and the phone never hears that it did.
      await phone.route("**/photos/*kind=release*", async (route) => { await route.fetch(); await route.abort(); });
      await phone.getByLabel("Add release form photo", { exact: true }).setInputFiles(file);
      await phone.getByText("Not sent", { exact: true }).waitFor();
      await phone.getByText("A photo isn't sent yet.").waitFor();
      expect(await flaws(phone)).toEqual([]);
      await shot(phone, "not-sent");

      // It never keeps the report from being saved.
      await phone.getByLabel("What was wrong").fill("Cleared the drain.");
      await phone.getByLabel("Finished", { exact: true }).check();
      await phone.getByRole("button", { name: "Save the visit" }).click();
      await phone.getByText("This report is in, and the office can see it.").waitFor();
      await phone.getByRole("link", { name: "My jobs", exact: true }).click();
      await phone.getByText("A photo isn't sent yet.").waitFor();
      expect(await kept(phone)).toEqual([]); // nothing of it is stored on the phone

      const asked: string[] = [];
      const stay = (d: import("playwright-core").Dialog) => (asked.push(d.type()), d.dismiss());
      phone.on("dialog", stay);
      await phone.reload({ timeout: 2000 }).catch(() => {});
      expect(asked).toEqual(["beforeunload"]);
      await phone.getByText("A photo isn't sent yet.").waitFor();
      phone.off("dialog", stay);

      await phone.unroute("**/photos/*kind=release*");
      await phone.getByRole("button", { name: "Try again" }).click();
      await phone.getByText("A photo isn't sent yet.").waitFor({ state: "detached" });
      expect((await photos()).filter((p) => p.kind === "release")).toHaveLength(1);
      expect(await photos()).toHaveLength(before + 1);
      await phone.reload(); // and nothing is asked any more
    });

    it("goes by itself when the connection is back, and is asked about when signing out", async () => {
      await phone.goto(`/jobs/AR${asks.number}`);
      await phone.getByText("Add a photo that is already on this phone").click();
      await phone.getByLabel("What is on it?").selectOption("Appliance");
      const files = [await picture("One"), await picture("Two")];
      await phone.context().setOffline(true);
      await phone.getByLabel("Choose from this phone").setInputFiles(files);
      await phone.getByText("2 photos aren't sent yet.").waitFor();
      expect(await flaws(phone)).toEqual([]);
      const said = phone.waitForEvent("dialog").then(async (d) => { const words = d.message(); await d.dismiss(); return words; });
      await phone.getByRole("button", { name: "Menu" }).click();
      await phone.getByRole("button", { name: "Sign out" }).click();
      expect(await said).toBe("2 photos aren't sent yet, and signing out deletes them. Sign out anyway?");
      await phone.context().setOffline(false);
      await phone.getByText("2 photos aren't sent yet.").waitFor({ state: "detached" });
      await expect.poll(async () => (await photos()).filter((p) => p.kind === "appliance").length).toBe(2);
      await expect.poll(() => phone.getByRole("button", { name: "Appliance", exact: true }).count()).toBe(2);
      expect(await flaws(phone)).toEqual([]);
      await shot(phone, "job-full");
    });

    it("a picture that can't be opened says so", async () => {
      await phone.goto(`/jobs/AR${asks.number}`);
      await phone.getByLabel("Add fault photo", { exact: true }).setInputFiles({ name: "photo.jpg", mimeType: "image/jpeg", buffer: Buffer.from("no picture") });
      await phone.getByText("This picture can't be opened here.").waitFor();
      expect(await flaws(phone)).toEqual([]);
      await phone.getByRole("button", { name: "Throw it away" }).click();
      await phone.getByText("This picture can't be opened here.").waitFor({ state: "detached" });
      await phone.context().close();
    });

    it("the office finds the plate at the top, says what is on a photo, and adds one", async () => {
      for (const viewport of [PHONE, COMPUTER]) {
        await office.setViewportSize(viewport);
        await office.goto(`/jobs/AR${asks.number}`);
        await office.getByRole("button", { name: "Release form", exact: true }).waitFor();
        await office.waitForLoadState("networkidle");
        expect(await flaws(office)).toEqual([]);
        await shot(office, `office-${viewport.width}`);
      }
      expect(await office.getByText("already on this phone").count()).toBe(0);
      await office.getByRole("button", { name: "Fault", exact: true }).click();
      expect(await office.getByRole("button", { name: "Remove this photo" }).count()).toBe(0); // it is the technician's
      expect(await flaws(office)).toEqual([]);
      if (SHOTS) await office.screenshot({ path: `${SHOTS}/photos-office-open.png` });
      await office.getByLabel("What is on it?").selectOption("Rating plate");
      await office.getByText("Saved", { exact: true }).waitFor();
      await office.getByRole("button", { name: "Fault", exact: true }).waitFor({ state: "detached" });
      await office.getByRole("button", { name: "Rating plate", exact: true }).click();
      await office.getByText("2 photos of this, the last one first").waitFor();
      await office.getByRole("button", { name: "Close", exact: true }).click();
      await office.getByText("History", { exact: true }).click();
      await office.getByText("Photo: Fault → Rating plate").waitFor();

      // A job without that rule has one slot, and a copied job can't be added to.
      await office.goto(`/jobs/AR${paid.number}`);
      await office.getByText("Add rating plate photo").waitFor();
      expect(await office.getByText(/release form/i).count()).toBe(0);
      await office.goto("/jobs/AR501");
      await office.locator(".slot").getByText("None yet").waitFor();
      expect(await office.locator("input[type=file]").count()).toBe(0);
    });
  });

  describe("to-dos and assigned jobs", () => {
    const shot = async (page: Page, name: string) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/todos-${name}.png`, fullPage: true }); };
    const mine = () => technician.locator("section", { has: technician.getByRole("heading", { name: "Assigned to me" }) });

    it("a technician ticks one off, takes it back, and adds one for themselves", async () => {
      await technician.setViewportSize(PHONE);
      await technician.goto("/my-day");
      await mine().getByText("Overdue since").waitFor();
      const tick = mine().getByRole("checkbox", { name: "Hand in the van's papers" });
      await tick.click();
      await mine().getByText("Done", { exact: true }).waitFor();
      await tick.click();
      await mine().getByText("Done", { exact: true }).waitFor({ state: "detached" });
      await tick.click();
      await mine().getByText("Done", { exact: true }).waitFor();
      await technician.getByRole("button", { name: "Add one for myself" }).click();
      expect(await flaws(technician)).toEqual([]);
      await technician.getByLabel("What do you have to do?").fill("Buy cable ties");
      await technician.getByRole("button", { name: "Save", exact: true }).click();
      await mine().getByRole("checkbox", { name: "Buy cable ties" }).waitFor();
      expect(await flaws(technician)).toEqual([]);
      await shot(technician, "my-day");
    });

    it("opens the job of a to-do until it is ticked off, and an assigned job without a visit", async () => {
      const link = mine().getByRole("link", { name: /^AR/ });
      const address = (await link.getAttribute("href"))!;
      await link.click();
      await expect.poll(() => at(technician)).toBe(address);
      await technician.getByText("Leaks at the front").waitFor();
      await technician.goto("/my-jobs");
      await technician.getByText("Assigned to you", { exact: true }).waitFor();
      await technician.getByText("You have a to-do on this job").waitFor();
      expect(await flaws(technician)).toEqual([]);
      await shot(technician, "my-jobs");
      await technician.goto("/my-day");
      await mine().getByRole("checkbox", { name: /^Fetch the bearing kit/ }).click();
      await link.waitFor({ state: "detached" });
      await technician.goto(address);
      await technician.getByText("It isn't there, or it isn't one of yours.").waitFor();
    });

    it("the office adds, changes, ticks off and deletes", async () => {
      await office.setViewportSize(PHONE);
      await office.goto("/to-dos");
      await office.getByRole("button", { name: "New to-do" }).click();
      await office.getByLabel("What has to be done?").fill("Order gloves");
      await office.getByRole("combobox", { name: "Who", exact: true }).selectOption({ label: "Themba Technician" });
      await office.getByLabel("Job number, if it's about a job").fill("AR999999");
      expect(await flaws(office)).toEqual([]);
      await shot(office, "form");
      await office.getByRole("button", { name: "Save", exact: true }).click();
      await office.getByText("There is no job with that number.").waitFor();
      await office.getByLabel("Job number, if it's about a job").fill(`ar${paid.number}`);
      await office.getByRole("button", { name: "Save", exact: true }).click();
      const themba = office.getByRole("region", { name: "Themba Technician" });
      await themba.getByRole("link", { name: `AR${paid.number}` }).waitFor();
      await themba.getByRole("button", { name: "Change: Order gloves" }).click();
      await office.getByLabel("What has to be done?").fill("Order long gloves");
      await office.getByRole("button", { name: "Save", exact: true }).click();
      await themba.getByRole("checkbox", { name: "Order long gloves" }).click();
      await themba.waitFor({ state: "detached" });
      await office.locator("summary", { hasText: "Ticked off" }).click();
      await office.getByText(/^For Themba Technician, ticked off by Olive Owner/).waitFor();
      expect(await flaws(office)).toEqual([]);
      await shot(office, "ticked-off");
      await office.getByRole("button", { name: "Open again: Order long gloves" }).click();
      await themba.getByRole("button", { name: "Change: Order long gloves" }).click();
      office.once("dialog", (d) => d.accept());
      await office.getByRole("button", { name: "Delete it" }).click();
      await themba.waitFor({ state: "detached" });
    });

    it("the office does the same from the job, and says who looks after it", async () => {
      for (const viewport of [COMPUTER, PHONE]) {
        await office.setViewportSize(viewport);
        await office.goto(`/jobs/AR${errand.number}`);
        await expect.poll(() => office.getByLabel("Assigned to").locator("option:checked").textContent()).toBe("Tumi Technician");
        await office.getByText("Nothing to do for this job.").waitFor();
        await office.waitForLoadState("networkidle");
        expect(await flaws(office)).toEqual([]);
        await shot(office, `job-${viewport.width}`);
      }
      await office.getByRole("button", { name: "Add a to-do" }).click();
      await office.getByLabel("What has to be done?").fill("Find a matching knob");
      await office.getByRole("combobox", { name: "Who", exact: true }).selectOption({ label: "Themba Technician" });
      expect(await flaws(office)).toEqual([]);
      await office.getByRole("button", { name: "Save", exact: true }).click();
      await office.getByText("For Themba Technician").waitFor();
      await office.getByLabel("Assigned to").selectOption({ label: "Themba Technician" });
      await office.getByText("Saved", { exact: true }).waitFor();
      await office.getByText("History", { exact: true }).click();
      await office.getByText("Assigned to: Tumi Technician → Themba Technician").waitFor();
      await technician.goto(`/jobs/AR${errand.number}`);
      await technician.getByText("It isn't there, or it isn't one of yours.").waitFor();

      // A copied job can have a to-do, but nobody can be assigned to it.
      await office.goto("/jobs/AR501");
      await office.getByRole("button", { name: "Add a to-do" }).waitFor();
      expect(await office.getByRole("combobox", { name: "Assigned to" }).count()).toBe(0);
    });
  });

  describe("an appliance that was here before", () => {
    let earlier: { id: string; number: number };
    let again: { id: string; number: number };
    let its: { id: string };
    beforeAll(async () => {
      const add = (name: string, phone: string) => send(office, "POST", "/contacts", { kind: "person", name, phones: [phone], email: null, addresses: [{ line: "9 Tidal Road", suburb: "Seaview" }] }).then((r) => r.contact);
      const [before, now] = [await add("Olga Earlier", "084 555 0133"), await add("Neo Newer", "084 555 0144")];
      const job = (customer: { id: string }, serialNumber: string, reportedFault: string) =>
        send(office, "POST", "/jobs", { customerId: customer.id, payerId: customer.id, serviceAddress: { line: "9 Tidal Road", suburb: "Seaview" }, feeBeforeVisit: false, warranty: false, appliance: { type: "Oven", brand: "SMEG", model: "OV-DEMO90", serialNumber }, reportedFault });
      const users: { id: string; name: string }[] = await send(office, "GET", "/users");
      const who = (name: string) => users.find((u) => u.name === name)!.id;
      earlier = await job(before, "TR 0077-01", "Olga says it trips the power");
      const first = await send(office, "POST", `/jobs/${earlier.id}/visits`, { technicianId: who("Themba Technician"), date: TODAY });
      await send(office, "PUT", `/visits/${first.id}/close-out`, { result: "Finished", workNotes: "Olga Earlier let me in. Fitted a new element and tested it at 180 degrees. Her number is 084 555 0133." });
      again = await job(now, "tr007701", "It trips the power again");
      its = await send(office, "POST", `/jobs/${again.id}/visits`, { technicianId: who("Tumi Technician"), date: "2027-02-12" });
    });

    it("shows the office the earlier job, with who it was for", async () => {
      await check(office, `/jobs/AR${again.number}`, `AR${again.number}`, "Seen before");
      await office.getByText("The same serial number is on one other job.").waitFor();
      await office.getByText("SMEG Oven, OV-DEMO90, Olga Earlier").waitFor();
      await office.getByRole("link", { name: `AR${earlier.number}`, exact: true }).click();
      await expect.poll(() => heading(office).textContent()).toBe(`AR${earlier.number}`);
    });

    it("shows it while a serial number is typed on a new job, and nothing for one that says nothing", async () => {
      await office.setViewportSize(PHONE);
      await office.goto("/jobs/new");
      await office.getByLabel("Serial number").fill("N/A");
      await office.waitForTimeout(800);
      expect(await office.getByText("Seen before").count()).toBe(0);
      await office.getByLabel("Serial number").fill("TR0077-01");
      await office.getByText("Seen before, on 2 other jobs").click();
      await office.getByText("Fitted a new element").waitFor();
      expect(await flaws(office)).toEqual([]);
      if (SHOTS) await office.screenshot({ path: `${SHOTS}/seen-new-job.png`, fullPage: true });
    });

    it("shows the technician what was done, without the earlier client", async () => {
      const page = async () => (await technician.locator("#main").textContent()) ?? "";
      await check(technician, `/jobs/AR${again.number}`, `AR${again.number}`, "Seen before");
      await technician.getByText("Fitted a new element and tested it at 180 degrees.").waitFor();
      expect(await page()).not.toMatch(/Olga|Earlier|0133/);
      expect(await technician.getByRole("link", { name: `AR${earlier.number}` }).count()).toBe(0);

      await technician.setViewportSize(PHONE);
      await technician.goto(`/visits/${its.id}/finish`);
      await technician.getByText("Seen before, on one other job").click();
      await technician.getByText("[…] says it trips the power").waitFor();
      await technician.getByText("[…] stands for details of the client of that job.").waitFor();
      expect(await page()).not.toMatch(/Olga|Earlier|0133/);
      expect(await flaws(technician)).toEqual([]);
      if (SHOTS) await technician.screenshot({ path: `${SHOTS}/seen-report.png`, fullPage: true });
      // It follows what is typed.
      await technician.getByLabel("Serial number").fill("SOMETHING-ELSE-1");
      await expect.poll(() => technician.getByText("Seen before").count()).toBe(0);
      technician.once("dialog", (d) => d.accept());
      await technician.getByRole("button", { name: "Throw away what I typed" }).click();
    });
  });

  it("comes back to the same screen after signing in again", async () => {
    const page = await signIn(app, "themba@example.co.za");
    await page.goto("/my-jobs");
    await page.context().clearCookies();
    await page.reload();
    await page.getByLabel("Email").waitFor();
    expect(at(page)).toBe("/my-jobs");
  });
});

it("asked nothing from another website, and nothing broke", () => {
  expect(elsewhere).toEqual([]);
  expect(broken).toEqual([]);
});
