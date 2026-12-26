import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { CrmError } from "../../src/worker/adapters";
import { EVERY_15_MINUTES } from "../../src/worker/scheduled";
import { harness } from "../support/auth";

const B = "happy-appliances";
const bytes = (start: string, length = 40) => Uint8Array.from({ length }, (_, i) => (i < start.length ? start.charCodeAt(i) : i));
const JPG = bytes("\xff\xd8\xff\xe0");
const PDF = bytes("%PDF-1.7");

/** Bringing the photos in a made-up Bigin across, and a full backup of it (#57, ADR 0029). */
async function setup({ jobs = true } = {}) {
  const left = (await env.PHOTOS.list()).objects; // files outlive a test
  if (left.length > 0) await env.PHOTOS.delete(left.map((o) => o.key));
  const h = harness({ biginCopy: true, biginBackup: true });
  const owner = await h.setupOwner();
  const raw = (method: string, path: string, body?: unknown, cookie = owner) => h.call(method, `/api${path}`, body, cookie);
  const get = async (path: string) => (await raw("GET", path)).body;
  const act = async (action: string) => (await raw("POST", `/bigin-backup/${action}`)).body;
  const { bigin, archive, clock } = h.deps;
  const copyJobs = async () => {
    await raw("POST", "/bigin-copy/check");
    for (const start of [false, true]) {
      if (start) await raw("POST", "/bigin-copy/start");
      for (let i = 0; i < 40 && (await raw("POST", "/bigin-copy/step")).body.running; i++);
    }
  };
  const person = bigin.add("Contacts", { Last_Name: "Nandi Example", Mobile: "0821234567" });
  const job = bigin.add("Pipelines", { Deal_Name: "Oven", Job_Number: "AR501", Stage: "Doing", Contact_Name: { id: person, name: "Nandi Example" } });
  const visit = bigin.add("Events", { Event_Title: "Visit", Related_To: { id: job, name: "Oven" }, Start_DateTime: "2026-11-01T09:00:00+02:00", Owner: { name: "Old Hand", email: "old@example.co.za" } });
  if (jobs) await copyJobs();
  /** Does what the open screen does, until there is nothing left to do. */
  const finish = async () => {
    for (let i = 0; i < 200; i++) {
      const view = await act("step");
      if (!["counting", "saving"].includes(view.state)) return view;
    }
    throw new Error("The backup never finished");
  };
  const count = async () => (await act("count"), finish());
  const save = async () => (await count(), await act("start"), finish());
  const ours = async () => (await get("/jobs/AR501")).id as string;
  const photos = async () => ((await get(`/jobs/${await ours()}/photos`)) as { id: string; kind: string | null; by: string; at: number }[]).map((p) => p.id).sort();
  const stored = async (part: string) => (await env.PHOTOS.list({ prefix: `bigin/${B}/${part}` })).objects.map((o) => o.key.slice(`bigin/${B}/`.length));
  const text = async (name: string) => new TextDecoder().decode(await (await h.callRaw("GET", `/api/bigin-backup/lists/${name}`, undefined, {}, owner)).arrayBuffer());
  return { h, owner, raw, get, act, bigin, archive, clock, copyJobs, person, job, visit, finish, count, save, ours, photos, stored, text };
}

describe("counting first", () => {
  it("shows how much there is and what it costs, and copies nothing", async () => {
    const t = await setup();
    t.archive.pageSize = 2;
    for (let i = 0; i < 5; i++) t.archive.add("Events", t.visit, `photo${i}.jpg`, JPG, { size: 6e9 });
    const view = await t.count();
    expect(view).toMatchObject({ state: "counted", jobsCopied: true, files: { all: 5, bytes: 30e9, saved: 0, waiting: 5, failed: 0, photos: 0 }, cost: 0.37, lists: [] });
    expect(t.h.deps.calls.archive).toEqual(["files after null", "files after 1001", "files after 1003", "files after 1004"]);
    expect((await env.PHOTOS.list()).objects).toEqual([]);
    // It waits for the owner, however often the schedule comes by.
    t.clock.advanceMinutes(60);
    await t.h.scheduled(EVERY_15_MINUTES);
    expect(await t.get("/bigin-backup")).toMatchObject({ state: "counted" });
  });

  it("has to come before the copy, and so do the jobs", async () => {
    const t = await setup({ jobs: false });
    expect((await t.raw("POST", "/bigin-backup/start")).body).toEqual({ error: "count_first" });
    await t.count();
    expect((await t.raw("POST", "/bigin-backup/start")).body).toEqual({ error: "copy_jobs_first" });
    t.archive.ready = false;
    expect((await t.raw("POST", "/bigin-backup/count")).body).toEqual({ error: "bigin_not_connected" });
  });
});

describe("the photos", () => {
  it("hang on their job and visit, with their date and without a kind, and somebody can say what is on one", async () => {
    const t = await setup();
    const onVisit = t.archive.add("Events", t.visit, "a.jpg", JPG, { madeAt: Date.parse("2026-10-01T08:00:00Z") });
    const onJob = t.archive.add("Pipelines", t.job, "b.jpg", bytes("\x89PNG"));
    expect(await t.save()).toMatchObject({ state: "done", files: { all: 2, saved: 2, waiting: 0, failed: 0, photos: 2 }, failures: [] });
    const { results } = await env.DB.prepare("SELECT id, visit_id IS NOT NULL AS visit, kind, content_type, added_at FROM photo ORDER BY id").all();
    expect(results).toEqual([
      { id: `bigin-${onVisit}`, visit: 1, kind: null, content_type: "image/jpeg", added_at: Date.parse("2026-10-01T08:00:00Z") },
      { id: `bigin-${onJob}`, visit: 0, kind: null, content_type: "image/png", added_at: t.clock.now() },
    ]);
    const shown = await t.h.callRaw("GET", `/api/photos/bigin-${onVisit}`, undefined, {}, t.owner);
    expect([shown.headers.get("content-type"), new Uint8Array(await shown.arrayBuffer())]).toEqual(["image/jpeg", JPG]);
    // The job is still worked on in Bigin, which has no such label.
    const job = await t.ours();
    expect((await t.raw("PATCH", `/jobs/${job}/photos/bigin-${onVisit}`, { kind: "plate" })).status).toBe(200);
    expect((await t.raw("DELETE", `/jobs/${job}/photos/bigin-${onVisit}`)).body).toEqual({ error: "change_in_bigin" });
    expect((await t.get(`/jobs/${job}/photos`)).find((p: { id: string }) => p.id === `bigin-${onVisit}`)).toMatchObject({ kind: "plate", by: "Bigin copy", canRemove: false });
  });

  it("on a note hang on the job that the note is on", async () => {
    const t = await setup();
    const note = { module: "Events" as const, title: "", content: "See the photo", madeAt: "", changedAt: "", by: "" };
    t.archive.notes.push({ ...note, id: "1", recordId: t.visit }, { ...note, id: "2", module: "Pipelines", recordId: t.job }, { ...note, id: "3", module: "Contacts", recordId: t.person });
    const photo = t.archive.add("Notes" as never, "1", "a.jpg", JPG);
    const pdf = t.archive.add("Notes" as never, "2", "b.pdf", PDF);
    t.archive.add("Notes" as never, "3", "c.jpg", JPG);
    expect(await t.save()).toMatchObject({ files: { saved: 3, photos: 1 } });
    expect(await env.DB.prepare("SELECT id, visit_id IS NOT NULL AS visit FROM photo").all()).toMatchObject({ results: [{ id: `bigin-${photo}`, visit: 1 }] });
    expect((await t.get(`/jobs/${await t.ours()}/files`)).map((f: { id: string }) => f.id)).toEqual([pdf]);
  });

  it("are listed when they fail, and the rest goes on", async () => {
    const t = await setup();
    const good = t.archive.add("Events", t.visit, "good.jpg", JPG);
    t.archive.add("Events", t.visit, "half.jpg", JPG, { size: 90 });
    t.archive.add("Events", t.visit, "page.jpg", bytes("<html>"));
    const gone = t.archive.add("Events", t.visit, "gone.jpg", null);
    t.archive.add(null, "", "loose.jpg", JPG);
    const view = await t.save();
    expect(view).toMatchObject({ state: "done", files: { all: 5, saved: 1, failed: 4, photos: 1 } });
    expect(Object.fromEntries(view.failures.map((f: { name: string; problem: string }) => [f.name, f.problem]))).toEqual({
      "half.jpg": "Bigin says 90 bytes, and 40 arrived", "page.jpg": "It doesn't open as what its name says", "gone.jpg": "Bigin: the given URL seems to be wrong (INVALID_URL_PATTERN)",
      "loose.jpg": "Bigin doesn't say what it is on",
    });
    expect(await t.photos()).toEqual([`bigin-${good}`]);
    // Somebody puts it right in Bigin.
    t.archive.files.get(gone)!.bytes = JPG;
    t.archive.files.get(gone)!.size = 40;
    await t.save(); // reads the size again, and leaves what failed
    await t.act("retry");
    expect(await t.finish()).toMatchObject({ files: { saved: 2, failed: 3, photos: 2 } });
  });

  it("go on from where it stopped, and nothing is there twice", async () => {
    const t = await setup();
    for (let i = 0; i < 50; i++) t.archive.add("Events", t.visit, `photo${i}.jpg`, JPG);
    await t.count();
    await t.act("start");
    while ((await t.act("step")).files.saved === 0);
    expect(await t.act("stop")).toMatchObject({ state: "stopped", files: { saved: 20 } });
    expect(await t.act("step")).toMatchObject({ state: "stopped", files: { saved: 20 } });
    await t.act("start");
    t.archive.failures.push(new CrmError("Bigin: Internal server error", true));
    expect(await t.act("step")).toMatchObject({ state: "saving", lastError: "Bigin: Internal server error" });
    expect(await t.finish()).toMatchObject({ state: "done", lastError: null, files: { all: 50, saved: 50, photos: 50 } });
    const before = await t.photos();
    const files = await t.stored("files/");
    expect([before.length, files.length]).toEqual([50, 50]);
    // All over again, with one more since.
    const asked = t.h.deps.calls.archive.length;
    t.archive.add("Pipelines", t.job, "later.jpg", JPG);
    expect(await t.save()).toMatchObject({ files: { all: 51, saved: 51, photos: 51 } });
    expect(t.h.deps.calls.archive.slice(asked).filter((c) => /^file \d/.test(c))).toEqual(["file 1050"]);
  });

  it("find their job when that comes later, and stay when their visit is deleted in Bigin", async () => {
    const t = await setup();
    const later = t.bigin.add("Pipelines", { Deal_Name: "Fridge", Job_Number: "AR502", Stage: "Doing", Contact_Name: { id: t.person, name: "Nandi Example" } });
    const first = t.archive.add("Events", t.visit, "a.jpg", JPG);
    t.archive.add("Pipelines", later, "b.jpg", JPG);
    expect(await t.save()).toMatchObject({ files: { saved: 2, photos: 1 } });
    t.bigin.remove("Events", t.visit);
    await t.copyJobs();
    for (let i = 0; i < 6; i++) {
      t.clock.advanceMinutes(15);
      await t.h.scheduled(EVERY_15_MINUTES);
    }
    expect(await t.save()).toMatchObject({ files: { saved: 2, photos: 2 } });
    expect(await t.photos()).toEqual([`bigin-${first}`]);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM visit").first()).toEqual({ n: 0 });
    expect((await env.DB.prepare("PRAGMA foreign_key_check").all()).results).toEqual([]);
  });

  it("follow a visit that is put on another job in Bigin", async () => {
    const t = await setup();
    const other = t.bigin.add("Pipelines", { Deal_Name: "Fridge", Job_Number: "AR502", Stage: "Doing", Contact_Name: { id: t.person, name: "Nandi Example" } });
    const photo = t.archive.add("Events", t.visit, "a.jpg", JPG);
    await t.save();
    t.clock.advanceMinutes(1);
    t.bigin.change("Events", t.visit, { Related_To: { id: other, name: "Fridge" } });
    await t.copyJobs();
    for (let i = 0; i < 40 && (await t.raw("POST", "/bigin-copy/step")).body.running; i++);
    expect(await t.photos()).toEqual([]);
    expect((await t.get(`/jobs/${(await t.get("/jobs/AR502")).id}/photos`)).map((p: { id: string }) => p.id)).toEqual([`bigin-${photo}`]);
  });
});

describe("files that aren't pictures", () => {
  it("can be downloaded from the job, and never open as a page", async () => {
    const t = await setup();
    const pdf = t.archive.add("Pipelines", t.job, "Quote (old) é.pdf", PDF);
    t.archive.add("Contacts", t.person, "elsewhere.pdf", PDF);
    await t.save();
    const job = await t.ours();
    expect(await t.photos()).toEqual([]);
    expect(await t.get(`/jobs/${job}/files`)).toEqual([{ id: pdf, name: "Quote (old) é.pdf", at: t.clock.now() }]);
    const res = await t.h.callRaw("GET", `/api/jobs/${job}/files/${pdf}`, undefined, {}, t.owner);
    expect([res.headers.get("content-type"), res.headers.get("content-disposition")]).toEqual(["application/octet-stream", "attachment; filename*=UTF-8''Quote%20%28old%29%20%C3%A9.pdf"]);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(PDF);
    expect((await t.raw("GET", `/jobs/${job}/files/9999`)).status).toBe(404);
  });
});

describe("the backup", () => {
  it("holds a list of every kind of record, with Bigin's own count beside it", async () => {
    const t = await setup();
    t.archive.counts = { Tasks: 3 };
    t.archive.pageSize = 2;
    t.archive.notes.push(...[1, 2, 3].map((n) => ({ id: String(n), module: "Contacts" as const, recordId: t.person, title: "", content: `Line "${n}"\nand more`, madeAt: "2026-11-01", changedAt: "2026-11-01", by: "Office" })));
    const photo = t.archive.add("Events", t.visit, "a.jpg", JPG);
    const { lists } = await t.save();
    expect(lists.map((l: { name: string; inBigin: number | null; saved: number }) => [l.name, l.inBigin, l.saved])).toEqual([
      ["Contacts.zip", 1, 1], ["Accounts.zip", 0, 0], ["Pipelines.zip", 1, 1], ["Events.zip", 1, 1], ["Tasks.zip", 3, 0], ["Calls.zip", 0, 0], ["Products.zip", 0, 0], ["Notes.csv", null, 3], ["Files.csv", 1, 1],
    ]);
    expect(await t.text("Contacts.zip")).toBe("PK list of Contacts");
    const notes = await t.text("Notes.csv");
    expect(notes.match(/Note id/g)).toHaveLength(1);
    expect(notes).toContain('3,Contacts,b00001,,"Line ""3""\nand more",2026-11-01,2026-11-01,Office\r\n');
    expect(await t.text("Files.csv")).toContain(`${photo},a.jpg,Events,${t.visit},2026-11-02T08:00:00.000Z,40,yes,,bigin/${B}/files/${photo}\r\n`);
    expect(await t.stored("pages/")).toEqual([]);
    expect((await t.raw("GET", "/bigin-backup/lists/..%2Ffiles%2F1000")).status).toBe(404);
  });

  it("goes on by itself every quarter of an hour, in turns with the copy", async () => {
    const t = await setup();
    for (let i = 0; i < 60; i++) t.archive.add("Events", t.visit, `photo${i}.jpg`, JPG);
    await t.count();
    await t.act("start");
    const asked: number[] = [];
    for (let i = 0; i < 40 && (await t.get("/bigin-backup")).state !== "done"; i++) {
      const [archive, crm] = [t.h.deps.calls.archive.length, t.h.deps.calls.crm.length];
      t.clock.advanceMinutes(15);
      await t.h.scheduled(EVERY_15_MINUTES);
      const [a, c] = [t.h.deps.calls.archive.length - archive, t.h.deps.calls.crm.length - crm];
      expect(a === 0 || c === 0).toBe(true);
      asked.push(a);
    }
    expect(Math.max(...asked)).toBeLessThanOrEqual(44);
    expect(await t.get("/bigin-backup")).toMatchObject({ state: "done", files: { saved: 60, photos: 60 } });
  });

  it("makes an export again when Bigin lost it", async () => {
    const t = await setup();
    await t.count();
    await t.act("start");
    await t.act("step");
    t.archive.failures.push(new CrmError("Bigin: the export ended as FAILED", false));
    expect(await t.act("step")).toMatchObject({ lastError: "Bigin: the export ended as FAILED" });
    expect((await t.finish()).state).toBe("done");
    expect(t.h.deps.calls.archive.filter((c) => c === "export Contacts")).toHaveLength(2);
  });
});
