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
  const { orders } = await send(office, "POST", `/jobs/${paid.id}/parts-orders`, { supplier: "Demo Supplies", parts: [{ partNumber: "DEMO-1102", description: "Door seal", quantity: 1 }] });
  await send(office, "PATCH", `/parts-orders/${orders[0].id}`, { arrived: true });
  await send(office, "POST", `/jobs/${ordered.id}/parts-orders`, { supplier: "Demo Supplies", orderDate: "2026-01-05", expectedDate: "2026-01-09", parts: [{ partNumber: "DEMO-1101", description: "Bearing kit", quantity: 1 }] });
  await send(office, "POST", `/jobs/${done.id}/transition`, { to: "Closed", reason: "Repaired" });

  technician = await signIn(app, "tumi@example.co.za", { viewport: PHONE });
  for (const page of [office, technician]) {
    page.on("request", (r) => { if (!r.url().startsWith(`${ORIGIN}/`) && !r.url().startsWith("blob:")) elsewhere.push(r.url()); });
    page.on("pageerror", (e) => broken.push(e.message));
    page.on("console", (m) => { if (/content security policy|permissions policy/i.test(m.text())) broken.push(m.text()); });
  }
}, 120_000);
afterAll(() => app?.stop());

const heading = (page: Page) => page.locator("#main h1");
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
    ["a new job", () => "/jobs/new", () => "New job"],
    ["a job", () => `/jobs/AR${paid.number}`, () => `AR${paid.number}`, "Tumi Technician"],
    ["a job that waits for the fee", () => `/jobs/AR${fee.number}`, () => `AR${fee.number}`, "Fee is paid"],
    ["the planner", () => "/planner", () => "Planner", "Tumi Technician, today"],
    ["the planner on another day", () => "/planner?day=2027-02-10", () => "Planner", "Nothing planned."],
    ["Parts", () => "/parts", () => "Parts", "Overdue"],
    ["People", () => "/people", () => "People", "Find a contact"],
    ["a contact", () => `/people/${contact.id}`, () => "Nandi Example", "Milkwood"],
    ["a contact from Bigin", () => "/people/copied", () => "Peter Sample", "Change this in Bigin"],
    ["a job from Bigin", () => "/jobs/AR501", () => "AR501", "Service report from Bigin"],
    ["a message", () => `/jobs/AR${paid.number}/message`, () => "Message", "Marguerite van der Voorbeeld-Placeholder"],
    ["a message that needs something filled in", () => "/jobs/AR501/message?kind=parts-ordered", () => "Message", "Fill in [date] first."],
    ["a company", () => "/people/company", () => "Milkwood Rentals", "Peter Sample"],
    ["a new contact", () => "/people/new", () => "New contact"],
    ["the job form", () => `/people/${contact.id}/new-job`, () => "New job", "For Nandi Example"],
    ["Settings", () => "/settings", () => "Settings", "Partners"],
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

    // A number that looks private gets a warning, and a photo still goes up and opens by itself.
    await technician.getByLabel("What was wrong").fill("The client's ID is 800101 5009 087.");
    await technician.getByText("This looks like an ID number.").waitFor();
    expect(await flaws(technician)).toEqual([]);
    await technician.locator("input[type=file]").setInputFiles({ name: "photo.png", mimeType: "image/png", buffer: await technician.screenshot() });
    const thumb = technician.getByAltText("Visit photo");
    await expect.poll(() => thumb.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(100);
    if (SHOTS) await technician.screenshot({ path: `${SHOTS}/private-number.png`, fullPage: true });
    const photo = await technician.context().newPage();
    await photo.goto(await thumb.evaluate((img: HTMLImageElement) => img.src));
    expect(await photo.locator("img").evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(100);
    await photo.close();
  });

  it("the forms that open inside a screen", async () => {
    const forms: [string, string[]][] = [
      [`/jobs/AR${paid.number}`, ["Move by hand", "Move", "Order parts", "Edit the problem"]],
      [`/jobs/AR${paid.number}`, ["Edit the people"]],
      [`/jobs/AR${paid.number}`, ["Edit the appliance"]],
      [`/people/${contact.id}`, ["Edit"]],
      [`/people/${contact.id}/new-job`, ["+ Make, model, serial number, billing contact", "Warranty job"]],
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
    expect(await office.locator(".list .item").count()).toBe(4); // the fifth is closed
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
    await office.getByLabel("Phone", { exact: true }).fill("+44 (0)20 7946 0958");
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
    await tabTo("Find a contact");
    await type("084 555 0133");
    await office.getByText("New contact for 084 555 0133").waitFor();
    await tabTo("New contact for");
    await office.keyboard.press("Enter");
    await tabTo("Name");
    await type("Aisha Testcase");
    await tabTo("Suburb");
    await type("Seaview");
    await office.keyboard.press("Enter");
    await office.getByText("For Aisha Testcase").waitFor();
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

  it("shows a contact from Bigin with its company, and leaves changing it to Bigin", async () => {
    await office.goto("/people/copied");
    await office.getByText("Check this number").waitFor();
    expect(await office.getByRole("button", { name: "Edit" }).count()).toBe(0);
    expect(await office.locator('a[href^="tel:"]').count()).toBe(1);
    await office.getByRole("link", { name: "Milkwood Rentals" }).click();
    await expect.poll(() => heading(office).textContent()).toBe("Milkwood Rentals");
    await office.getByRole("link", { name: "Peter Sample" }).click();
    await expect.poll(() => at(office)).toBe("/people/copied");
  });

  it("leaves changing a job from Bigin to Bigin, until somebody works on it here", async () => {
    await office.goto("/jobs/AR502");
    await office.getByText("This job comes from Bigin").waitFor();
    await office.getByText("Old Hand, done").waitFor();
    for (const name of ["Move by hand", "Take off", "Order parts", "Edit the problem", "Edit the people", "Edit the appliance", "Move"]) expect([name, await office.getByRole("button", { name, exact: true }).count()]).toEqual([name, 0]);
    office.once("dialog", (d) => d.accept());
    await office.getByRole("button", { name: "Work on this job here" }).click();
    for (const name of ["Move by hand", "Take off", "Order parts", "Edit the problem", "Edit the people", "Edit the appliance", "Move"]) await office.getByRole("button", { name, exact: true }).waitFor();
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
    expect(await office.getByLabel("Phone", { exact: true }).inputValue()).toBe("082 555 0199");
  });

  it("saves a contact without a number, and one with an odd number once asked", async () => {
    await office.goto("/people/new");
    await office.getByLabel("Name").fill("Lindiwe Demo");
    await office.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(() => heading(office).textContent()).toBe("Lindiwe Demo");
    await office.getByRole("button", { name: "Edit" }).click();
    await office.getByLabel("Phone", { exact: true }).fill("20 7946 0958");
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
    await office.getByText("Overdue").waitFor();
    await office.context().setOffline(true);
    await office.getByRole("link", { name: "Jobs", exact: true }).click();
    await office.getByText("Couldn't load the jobs. There is no connection.").waitFor();
    expect(await flaws(office)).toEqual([]);
    await office.context().setOffline(false);
    await office.getByRole("button", { name: "Try again" }).click();
    await office.getByText("Nandi Example").first().waitFor();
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
