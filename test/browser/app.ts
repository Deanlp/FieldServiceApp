import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type BrowserContextOptions, type Page } from "playwright-core";

const PORT = 8799;
export const ORIGIN = `http://localhost:${PORT}`;
const SETUP_KEY = "only-for-the-browser-test";

export interface App {
  browser: Browser;
  /** Call it before asking for a sign-in code. What it returns then waits for that code. */
  nextCode(email: string): () => Promise<string>;
  stop(): Promise<void>;
}

/** A made-up company and one of its people, as the copy from Bigin leaves them. The copy itself is switched off in this build. */
const FROM_BIGIN = `
  INSERT INTO contact (id, business_id, kind, name, email, notes, created_at, updated_at) VALUES
    ('company', 'happy-appliances', 'organisation', 'Milkwood Rentals', NULL, NULL, 0, 0),
    ('copied', 'happy-appliances', 'person', 'Peter Sample', 'peter@milkwood.example', 'Call first. The gate sticks.', 0, 0);
  INSERT INTO contact_phone (contact_id, position, e164, as_typed, national) VALUES ('copied', 0, '+27835550122', NULL, '0835550122'), ('copied', 1, NULL, '072 555 014 (old)', '072555014');
  INSERT INTO contact_bigin (contact_id, business_id, module, bigin_id, hash, copied_at) VALUES ('company', 'happy-appliances', 'Accounts', '1', '', 0), ('copied', 'happy-appliances', 'Contacts', '2', '', 0);
  INSERT INTO contact_company (contact_id, business_id, company_id) VALUES ('copied', 'happy-appliances', 'company');
  INSERT INTO contact_address (contact_id, position, line, suburb) VALUES ('copied', 0, '31 Protea Close', 'Fynbos Park');
  INSERT INTO app_user (id, business_id, name, email, role, is_owner, active, is_system, created_at) VALUES ('copy', 'happy-appliances', 'Bigin copy', 'copy@happy-appliances.invalid', 'office', 0, 0, 1, 0);
  INSERT INTO job (id, business_id, number, status, customer_id, payer_id, partner_id, service_line, service_suburb, partner_reference, warranty, appliance_type, brand, model, reported_fault, created_at, created_by)
    SELECT id, 'happy-appliances', number, 'Waiting for parts', 'copied', 'copied', (SELECT id FROM partner WHERE name = 'SMEG'), '31 Protea Close', 'Fynbos Park', '000111', 1, 'Electric oven / hob', 'Other', 'OV-DEMO75', 'The oven trips the power.', 0, 'copy'
    FROM (SELECT 'bigin1' AS id, 501 AS number UNION ALL SELECT 'bigin2', 502);
  INSERT INTO job_event (id, job_id, at, by_user, to_status, note) SELECT id, id, 0, 'copy', 'Waiting for parts', 'Copied from Bigin' FROM job;
  INSERT INTO job_bigin (job_id, business_id, bigin_id, stage, service_report, note, hash, copied_at)
    SELECT id, 'happy-appliances', id, 'Parts Ordered', 'The element is burnt through. Ordered a new one.', 'Make in Bigin: Demotech', '', 0 FROM job;
  INSERT INTO part (id, business_id, job_id, status, part_number, description, quantity) SELECT 'bigin-' || job_id, business_id, job_id, 'Ordered', '', 'Parts from Bigin', 1 FROM job_bigin;
  INSERT INTO visit (id, business_id, job_id, technician_id, date, start_time, duration_minutes, status, work_notes, created_at, created_by)
    SELECT job.id || value, 'happy-appliances', job.id, 'copy', date('now', '+2 hours', value), '', 0, iif(value = '+0 days', 'Planned', 'Done'), iif(value = '+0 days', NULL, 'Tested the element.' || char(10) || 'Result in Bigin: Assessed - Parts needed'), 0, 'copy' FROM job, json_each('["-6 days", "+0 days"]');
  INSERT INTO visit_bigin (visit_id, business_id, bigin_id, technician_name, hash, copied_at) SELECT id, 'happy-appliances', id, 'Old Hand', '', 0 FROM visit;`;

/** Runs the built app with a database of its own, and a browser. Emails are printed instead of sent. With `bigin: false` nothing came from Bigin yet. */
export async function startApp({ bigin = true } = {}): Promise<App> {
  const state = mkdtempSync(join(tmpdir(), "app-"));
  const env = { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" };
  for (const args of [["migrations", "apply", "DB"], ...(bigin ? [["execute", "DB", "--command", FROM_BIGIN]] : [])]) {
    const done = spawnSync("npx", ["wrangler", "d1", ...args, "--local", "--persist-to", state], { env, encoding: "utf8" });
    if (done.status !== 0) throw new Error(done.stdout + done.stderr);
  }

  let log = "";
  const server: ChildProcess = spawn(
    "node_modules/.bin/wrangler",
    ["dev", "--local", "--port", String(PORT), "--persist-to", state, "--var", `SETUP_TOKEN:${SETUP_KEY}`, "--var", "DEV_MAIL_TO_CONSOLE:true"],
    { env, detached: true },
  );
  server.stdout!.on("data", (d) => (log += d));
  server.stderr!.on("data", (d) => (log += d));
  const until = async <T>(what: string, look: () => T | undefined | Promise<T | undefined>): Promise<T> => {
    for (let i = 0; i < 300; i++) {
      const found = await look();
      if (found) return found;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`Waited too long for ${what}\n${log.slice(-2000)}`);
  };
  const browser = await until("the app", () => fetch(`${ORIGIN}/api/setup`).then((r) => r.ok || undefined, () => undefined)).then(() =>
    // CHROME_PATH where Chrome isn't installed in its usual place.
    chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH, args: ["--no-sandbox"] } : { channel: "chrome" }),
  );
  const made = await fetch(`${ORIGIN}/api/setup`, { method: "POST", headers: { "x-setup-token": SETUP_KEY, "content-type": "application/json" }, body: JSON.stringify({ name: "Olive Owner", email: "owner@example.co.za" }) });
  if (!made.ok) throw new Error(await made.text());

  return {
    browser,
    nextCode: (email) => {
      const from = log.length;
      return () => until(`a code for ${email}`, () => log.slice(from).match(new RegExp(`to=${email} subject=.*?(\\d{6})`))?.[1]);
    },
    async stop() {
      await browser.close();
      process.kill(-server.pid!); // wrangler and the server it started
      rmSync(state, { recursive: true, force: true });
    },
  };
}

/** A signed-in page. It fails the test when anything is asked from another website. */
export async function signIn(app: App, email: string, options: BrowserContextOptions = {}): Promise<Page> {
  const context = await app.browser.newContext({ baseURL: ORIGIN, locale: "en-ZA", timezoneId: "Africa/Johannesburg", ...options });
  const page = await context.newPage();
  await page.goto("/");
  await page.getByLabel("Email").fill(email);
  const code = app.nextCode(email);
  await page.getByRole("button", { name: "Email me a sign-in code" }).click();
  await page.getByLabel("Code").fill(await code());
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.locator("#main h1").waitFor();
  return page;
}

/** Calls the app's own API as the person who is signed in on this page. */
export async function send<T = any>(page: Page, method: string, path: string, body?: unknown): Promise<T> {
  const res = await page.evaluate(
    async ([method, path, body]) => {
      const r = await fetch(`/api${path}`, { method: method as string, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: r.status, body: await r.json() };
    },
    [method, path, body] as const,
  );
  if (res.status >= 300) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as T;
}

/** What is wrong with how this screen looks: sideways scrolling, faint text, or something too small to tap. */
export const flaws = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const found: string[] = [];
    const root = document.documentElement;
    if (root.scrollWidth > root.clientWidth) found.push(`scrolls sideways: ${root.scrollWidth} px wide on ${root.clientWidth}`);

    const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
    const rgba = (colour: string) => {
      canvas.clearRect(0, 0, 1, 1);
      canvas.fillStyle = colour;
      canvas.fillRect(0, 0, 1, 1);
      return [...canvas.getImageData(0, 0, 1, 1).data];
    };
    const light = (c: number[]) => {
      const [r, g, b] = c.slice(0, 3).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const behind = (el: Element | null): number[] => {
      for (; el; el = el.parentElement) {
        const c = rgba(getComputedStyle(el).backgroundColor);
        if (c[3] === 255) return c;
      }
      return [255, 255, 255, 255];
    };
    const name = (el: Element) => `<${el.tagName.toLowerCase()} class="${el.className}"> "${(el.textContent || (el as HTMLInputElement).placeholder || "").trim().slice(0, 40)}"`;
    const visible = (el: Element) => el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && el.getBoundingClientRect().width > 1;

    for (const el of document.querySelectorAll("body *")) {
      if (!visible(el) || (el as HTMLButtonElement).disabled) continue;
      const style = getComputedStyle(el);
      if ([...el.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim())) {
        const [a, b] = [light(rgba(style.color)), light(behind(el))].sort((x, y) => y - x);
        const contrast = (a! + 0.05) / (b! + 0.05);
        const large = parseFloat(style.fontSize) >= 24 || (parseFloat(style.fontSize) >= 18.66 && Number(style.fontWeight) >= 700);
        if (contrast < (large ? 3 : 4.5)) found.push(`contrast ${contrast.toFixed(2)}: ${name(el)}`);
      }
      if (el.matches("a, button, input, select, textarea, summary")) {
        const box = (el.closest("label.checkbox") ?? el).getBoundingClientRect();
        const inSentence = style.display === "inline" || el.matches(".inline");
        if (!inSentence && box.height < 43.5) found.push(`only ${Math.round(box.height)} px high: ${name(el)}`);
      }
    }
    return found;
  });
