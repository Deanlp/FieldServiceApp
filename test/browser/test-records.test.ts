import type { Page } from "playwright-core";
import { afterAll, beforeAll, expect, it } from "vitest";
import { flaws, ORIGIN, send, signIn, startApp, type App } from "./app";

/** Clearing the test records once, in an app that never saw Bigin (#100, ADR 0032). Everybody is made up. */
const SHOTS = process.env.SHOTS;
let app: App;
let owner: Page;

beforeAll(async () => {
  app = await startApp({ bigin: false });
  owner = await signIn(app, "owner@example.co.za", { viewport: { width: 360, height: 740 } });
}, 120_000);
afterAll(() => app?.stop());

/** In every size, and in light and dark. */
async function looksRight(name: string) {
  const wrong: string[] = [];
  for (const width of [360, 1280]) {
    for (const colorScheme of ["light", "dark"] as const) {
      await owner.setViewportSize({ width, height: 740 });
      await owner.emulateMedia({ colorScheme });
      wrong.push(...(await flaws(owner)).map((f) => `${width}, ${colorScheme}: ${f}`));
      if (SHOTS) await owner.screenshot({ path: `${SHOTS}/clear-${name}-${width}-${colorScheme}.png`, fullPage: true });
    }
  }
  await owner.setViewportSize({ width: 360, height: 740 });
  expect(wrong).toEqual([]);
}

it("clears every job and contact after the owner looked at the names, and only once", { timeout: 90_000 }, async () => {
  await owner.goto("/settings");
  await owner.getByRole("link", { name: "Clear the test records" }).click();
  await owner.getByText("so there is nothing to clear.").waitFor();
  await looksRight("empty");

  const add = (name: string, kind = "person") => send(owner, "POST", "/contacts", { kind, name, phones: ["082 555 0101"], addresses: [{ line: "14 Kettle Lane", suburb: "Milkwood" }] }).then((r) => r.contact);
  await add("Example Letting", "organisation");
  const job = (who: { id: string }) =>
    send(owner, "POST", "/jobs", { customerId: who.id, payerId: who.id, serviceAddress: { line: "14 Kettle Lane", suburb: "Milkwood" }, warranty: false, feeBeforeVisit: false, appliance: { type: "Oven" }, reportedFault: "Not hot" });
  await job(await add("Nandi Example"));
  await job(await add("Marguerite van der Voorbeeld-Placeholder"));

  await owner.reload();
  await owner.getByRole("heading", { name: "2 jobs" }).waitFor();
  await owner.getByRole("heading", { name: "3 contacts" }).waitFor();
  await owner.getByText("Example Letting, company").waitFor();
  await looksRight("list");
  const button = owner.getByRole("button", { name: "Delete all of it for good" });
  const sure = owner.getByLabel("I looked at every name, and all of them are made up");
  expect(await button.isDisabled()).toBe(true);

  // Somebody adds one while the owner is looking.
  await job(await add("Pieter Example"));
  await sure.check();
  owner.once("dialog", (d) => d.accept());
  await button.click();
  await owner.getByText("Something was added or changed in the meantime").waitFor();
  await owner.getByRole("heading", { name: "3 jobs" }).waitFor();
  expect(await sure.isChecked()).toBe(false);

  // Saying no to the question keeps everything.
  await sure.check();
  owner.once("dialog", (d) => d.dismiss());
  await button.click();
  expect((await send(owner, "GET", "/test-records")).jobs).toHaveLength(3);

  owner.once("dialog", (d) => d.accept());
  await button.click();
  await owner.getByText("The test records are cleared. Everything in the app counts as real now").waitFor();
  await owner.getByText("Olive Owner cleared 3 jobs, 4 contacts and 0 photos on").waitFor();
  expect(await button.count()).toBe(0);
  await looksRight("done");

  await owner.goto("/jobs");
  await expect.poll(() => owner.locator("#main").textContent()).not.toMatch(/Example/);
  expect((await job(await add("Zanele Example"))).number).toBe(90001);
  await owner.goto("/test-records");
  await owner.getByText("so this can't be done again.").waitFor();
  expect(await owner.getByText("Zanele").count()).toBe(0);
  expect(owner.url()).toBe(`${ORIGIN}/test-records`);
});
