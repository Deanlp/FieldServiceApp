import { Hono } from "hono";
import { copiedContact, type BiginModule, type CopiedContact } from "../domain/bigin-record";
import { isSaPhone } from "../domain/phone";
import { OutsideSystemError, type BiginPage, type Crm } from "./adapters";
import type { AppContext, Clock } from "./app";
import { requireOwner } from "./auth";
import type { BusinessDb } from "./business";
import { phoneRow } from "./contacts";
import { sha256Hex } from "./crypto";

/**
 * Copies contacts and companies from Bigin until the switch (ADR 0015). Bigin is only read.
 *
 * One pass is a `bigin_run`: companies first, then people, a page at a time. A page's changes and the place
 * to go on from are saved together, so a pass that stops halfway goes on from there and nothing is done twice.
 * A check is the same pass, but it adds and changes no contact. The copy itself runs only after the owner
 * has seen a check and started it: then the schedule keeps it going.
 */

/** Per scheduled run. A page takes about 16 queries, and the smallest Cloudflare plan allows 50 in a run. */
const PAGES_PER_RUN = 2;
/** Read a little more than what changed since the last pass, because Bigin's clock and ours may differ. */
const OVERLAP_MS = 10 * 60_000;
/** A page that takes longer than this has died, so that another may do it. */
const BUSY_MS = 2 * 60_000;
/** What a check read about clients isn't kept for longer than this. */
const KEEP_CHECK_MS = 7 * 86_400_000;
const ON = "bigin_copy_on";
/** The most rows of each kind that the report shows. The totals count them all. */
const SHOWN = 100;

type Reason = "two_matches" | "match" | "check_number" | "no_name";
interface Run {
  id: string;
  trial: number;
  since: number | null;
  module: BiginModule;
  page_token: string | null;
  page_token_expires_at: number | null;
  companies: number;
  people: number;
  added: number;
  changed: number;
  linked: number;
  same: number;
  skipped: number;
  started_at: number;
  finished_at: number | null;
  last_error: string | null;
  last_error_at: number | null;
}

const isOn = async (db: BusinessDb) => (await db.prepare("SELECT 1 FROM app_setting WHERE key = ? AND business_id = :business").bind(ON).first()) !== null;
const openRun = (db: BusinessDb) => db.prepare("SELECT * FROM bigin_run WHERE business_id = :business AND finished_at IS NULL").first<Run>();
const lastRun = (db: BusinessDb, trial: boolean) =>
  db.prepare("SELECT * FROM bigin_run WHERE business_id = :business AND finished_at IS NOT NULL AND trial = ? ORDER BY started_at DESC LIMIT 1").bind(trial ? 1 : 0).first<Run>();

const newRun = (db: BusinessDb, trial: boolean, since: number | null, now: number) =>
  db.prepare("INSERT INTO bigin_run (id, business_id, trial, since, module, started_at) VALUES (?, :business, ?, ?, 'Accounts', ?)").bind(crypto.randomUUID(), trial ? 1 : 0, since, now);

const clearNotes = (db: BusinessDb, trial: boolean) => db.prepare("DELETE FROM bigin_note WHERE business_id = :business AND trial = ?").bind(trial ? 1 : 0);
const clearSeen = (db: BusinessDb) => db.prepare("DELETE FROM bigin_seen WHERE business_id = :business");
const clearCheck = (db: BusinessDb) => [clearNotes(db, true), clearSeen(db), db.prepare("DELETE FROM bigin_run WHERE business_id = :business AND trial = 1")];

/** Rows for `json_each(?)`, so that a page of any size takes a few queries. Split, because one value may be at most 2 MB. */
function* inGroups(rows: unknown[]): Generator<string> {
  let group: string[] = [];
  let size = 0;
  for (const row of rows) {
    const text = JSON.stringify(row);
    if (size + text.length > 400_000 && group.length > 0) {
      yield `[${group.join(",")}]`;
      [group, size] = [[], 0];
    }
    group.push(text);
    size += text.length;
  }
  if (group.length > 0) yield `[${group.join(",")}]`;
}

/** A contact here that has no Bigin record yet, so a Bigin record may turn out to be the same one. */
type Free = { key: string; id: string; name: string };
type Planned = CopiedContact & { contactId: string; hash: string };

/** Does one page of the open run, if there is one and nobody else is at it. Answers whether there is more to do. */
export async function copyPage(db: BusinessDb, crm: Crm, clock: Clock): Promise<boolean> {
  const run = await db
    .prepare("UPDATE bigin_run SET busy_until = ? WHERE business_id = :business AND finished_at IS NULL AND (busy_until IS NULL OR busy_until <= ?) RETURNING *")
    .bind(clock.now() + BUSY_MS, clock.now())
    .first<Run>();
  if (!run) return false;
  try {
    // The way to the next page is good for a day. After a longer stop it starts at the first page again.
    const expired = run.page_token !== null && run.page_token_expires_at !== null && run.page_token_expires_at <= clock.now();
    if (expired) {
      await db.batch(fromTheStart(db, run));
      return true;
    }
    const page = await crm.page(run.module, { since: run.since, token: run.page_token });
    return await savePage(db, run, page, clock.now());
  } catch (e) {
    const known = e instanceof OutsideSystemError;
    if (!known) console.error("The copy from Bigin stopped", e instanceof Error ? e.message : "");
    // Bigin may refuse an old page token. Without one the pass can always go on.
    if (known && !e.retryable && run.page_token) await db.batch(fromTheStart(db, run));
    await db
      .prepare("UPDATE bigin_run SET busy_until = NULL, last_error = ?, last_error_at = ? WHERE id = ? AND business_id = :business")
      .bind(known ? e.message.slice(0, 300) : "Something went wrong in the app", clock.now(), run.id)
      .run();
    return false;
  }
}

const fromTheStart = (db: BusinessDb, run: Run) => [
  db
    .prepare(
      `UPDATE bigin_run SET module = 'Accounts', page_token = NULL, page_token_expires_at = NULL, busy_until = NULL,
         companies = 0, people = 0, added = 0, changed = 0, linked = 0, same = 0, skipped = 0 WHERE id = ? AND business_id = :business`,
    )
    .bind(run.id),
  ...(run.trial ? [clearNotes(db, true), clearSeen(db)] : []),
];

async function savePage(db: BusinessDb, run: Run, page: BiginPage, now: number): Promise<boolean> {
  const { module } = run;
  const kind = module === "Contacts" ? "person" : "organisation";
  const records = page.records.map((r) => copiedContact(module, r));

  const json = (values: unknown[]) => JSON.stringify(values);
  const ids = json(records.map((r) => r.biginId));
  const [links, byPhone, byEmail, seen] = (await db.batch([
    db.prepare("SELECT bigin_id, contact_id, hash FROM contact_bigin WHERE business_id = :business AND module = ? AND bigin_id IN (SELECT value FROM json_each(?))").bind(module, ids),
    db
      .prepare(
        `SELECT p.e164 AS key, c.id, c.name FROM contact_phone p JOIN contact c ON c.id = p.contact_id
         WHERE p.e164 IN (SELECT value FROM json_each(?)) AND c.kind = ? AND c.business_id = :business AND c.id NOT IN (SELECT contact_id FROM contact_bigin WHERE business_id = :business)`,
      )
      .bind(json(records.flatMap((r) => r.phones)), kind),
    db
      .prepare(
        `SELECT c.email AS key, c.id, c.name FROM contact c
         WHERE c.email IN (SELECT value FROM json_each(?)) AND c.kind = ? AND c.business_id = :business AND c.id NOT IN (SELECT contact_id FROM contact_bigin WHERE business_id = :business)`,
      )
      .bind(json(records.flatMap((r) => r.email ?? [])), kind),
    db.prepare("SELECT bigin_id FROM bigin_seen WHERE business_id = :business AND module = ? AND key IN (SELECT 'id:' || value FROM json_each(?))").bind(module, ids),
  ])) as [D1Result<{ bigin_id: string; contact_id: string; hash: string }>, D1Result<Free>, D1Result<Free>, D1Result<{ bigin_id: string }>];

  const linkOf = new Map(links.results.map((l) => [l.bigin_id, l]));
  const free = [...byPhone.results, ...byEmail.results];
  const done = new Set(seen.results.map((s) => s.bigin_id)); // a check may meet a record twice, when it changed meanwhile
  const taken = new Set<string>();
  const count = { read: 0, added: 0, changed: 0, linked: 0, same: 0, skipped: 0 };
  const save: Planned[] = [];
  const notes: { biginId: string; name: string; reason: Reason; detail: string }[] = [];
  const read: CopiedContact[] = [];

  for (const r of records) {
    if (done.has(r.biginId)) continue;
    done.add(r.biginId);
    read.push(r);
    count.read++;
    const note = (reason: Reason, detail: string) => notes.push({ biginId: r.biginId, name: r.name, reason, detail });
    if (!r.name) {
      r.name = r.email ?? r.phones[0] ?? "No name";
      note("no_name", "");
    }
    const wrong = r.phones.filter((p) => !isSaPhone(p));
    if (wrong.length > 0) note("check_number", wrong.join(", "));

    const hash = await sha256Hex(JSON.stringify(r));
    const link = linkOf.get(r.biginId);
    if (link) {
      if (link.hash === hash) count.same++;
      else {
        count.changed++;
        save.push({ ...r, contactId: link.contact_id, hash });
      }
      continue;
    }
    // Phone and email together: if they point at two different contacts, a person has to say which it is.
    const same = new Map(free.filter((f) => !taken.has(f.id) && (r.phones.includes(f.key) || r.email === f.key)).map((f) => [f.id, f.name]));
    if (same.size > 1) {
      count.skipped++;
      note("two_matches", [...same.values()].join(", "));
      continue;
    }
    const [match] = same;
    if (match) {
      taken.add(match[0]);
      count.linked++;
      note("match", match[1]);
    } else count.added++;
    save.push({ ...r, contactId: match?.[0] ?? crypto.randomUUID(), hash });
  }

  const next = page.next ? module : module === "Accounts" ? "Contacts" : null;
  const writes: D1PreparedStatement[] = run.trial ? rememberSeen(db, module, read) : saveContacts(db, module, save, now);
  writes.push(
    db.prepare("DELETE FROM bigin_note WHERE business_id = :business AND trial = ? AND module = ? AND bigin_id IN (SELECT value FROM json_each(?))").bind(run.trial, module, json(read.map((r) => r.biginId))),
  );
  if (notes.length > 0) {
    writes.push(
      db
        .prepare(
          `INSERT INTO bigin_note (business_id, trial, module, bigin_id, reason, name, detail)
           SELECT :business, ?, ?, value->>'biginId', value->>'reason', value->>'name', value->>'detail' FROM json_each(?)`,
        )
        .bind(run.trial, module, json(notes)),
    );
  }
  writes.push(
    db
      .prepare(
        `UPDATE bigin_run SET module = ?, page_token = ?, page_token_expires_at = ?, busy_until = NULL, last_error = NULL, last_error_at = NULL, finished_at = ?,
           ${module === "Accounts" ? "companies = companies" : "people = people"} + ?, added = added + ?, changed = changed + ?, linked = linked + ?, same = same + ?, skipped = skipped + ?
         WHERE id = ? AND business_id = :business`,
      )
      .bind(next ?? module, page.next?.token ?? null, page.next?.expiresAt ?? null, next ? null : now, count.read, count.added, count.changed, count.linked, count.same, count.skipped, run.id),
  );
  if (!next) {
    writes.push(db.prepare("DELETE FROM bigin_run WHERE business_id = :business AND trial = ? AND id != ?").bind(run.trial, run.id));
    // Of what a check read, only numbers and emails that more than one record has are still needed.
    if (run.trial) {
      writes.push(
        db.prepare(
          `DELETE FROM bigin_seen WHERE business_id = :business AND NOT EXISTS (
             SELECT 1 FROM bigin_seen o WHERE o.business_id = :business AND o.module = bigin_seen.module AND o.key = bigin_seen.key AND o.bigin_id != bigin_seen.bigin_id)`,
        ),
      );
    }
  }
  await db.batch(writes);
  return next !== null;
}

function rememberSeen(db: BusinessDb, module: BiginModule, read: CopiedContact[]): D1PreparedStatement[] {
  const rows = read.flatMap(({ biginId, name, phones, email }) =>
    [`id:${biginId}`, ...phones.filter(isSaPhone).map((p) => `phone:${p}`), ...(email ? [`email:${email}`] : [])].map((key) => ({ key, biginId, name })),
  );
  return [...inGroups(rows)].map((group) =>
    db
      .prepare("INSERT OR IGNORE INTO bigin_seen (business_id, module, key, bigin_id, name) SELECT :business, ?, value->>'key', value->>'biginId', value->>'name' FROM json_each(?)")
      .bind(module, group),
  );
}

/** Adds new contacts and brings linked ones up to date. Until the switch Bigin is right wherever the two differ (ADR 0006). */
function saveContacts(db: BusinessDb, module: BiginModule, contacts: Planned[], now: number): D1PreparedStatement[] {
  return [...inGroups(contacts)].flatMap((group) => {
    const here = "(SELECT value->>'contactId' FROM json_each(?))";
    const rows = JSON.parse(group) as Planned[];
    const phones = rows.flatMap((c) => c.phones.map((p, position) => ({ contactId: c.contactId, position, ...phoneRow(p) })));
    return [
      db
        .prepare(
          `INSERT INTO contact (id, business_id, kind, name, email, notes, created_at, updated_at)
           SELECT value->>'contactId', :business, value->>'kind', value->>'name', value->>'email', value->>'notes', ?, ? FROM json_each(?) WHERE true
           ON CONFLICT (id) DO UPDATE SET name = excluded.name, email = excluded.email, notes = excluded.notes, updated_at = excluded.updated_at`,
        )
        .bind(now, now, group),
      db.prepare(`DELETE FROM contact_phone WHERE contact_id IN ${here}`).bind(group),
      db
        .prepare(
          `INSERT INTO contact_phone (contact_id, position, e164, as_typed, national)
           SELECT value->>'contactId', value->>'position', value->>'e164', value->>'asTyped', value->>'national' FROM json_each(?)`,
        )
        .bind(JSON.stringify(phones)),
      db.prepare(`DELETE FROM contact_address WHERE contact_id IN ${here}`).bind(group),
      db
        .prepare(
          `INSERT INTO contact_address (contact_id, position, line, suburb)
           SELECT value->>'contactId', 0, value->>'$.address.line', value->>'$.address.suburb' FROM json_each(?) WHERE value->>'$.address.line' IS NOT NULL`,
        )
        .bind(group),
      db
        .prepare(
          `INSERT INTO contact_bigin (contact_id, business_id, module, bigin_id, company_bigin_id, hash, copied_at)
           SELECT value->>'contactId', :business, ?, value->>'biginId', value->>'companyBiginId', value->>'hash', ? FROM json_each(?) WHERE true
           ON CONFLICT (contact_id) DO UPDATE SET company_bigin_id = excluded.company_bigin_id, hash = excluded.hash, copied_at = excluded.copied_at`,
        )
        .bind(module, now, group),
      // Links each person to their company, whichever of the two was copied first.
      ...(module === "Contacts" ? [db.prepare(`DELETE FROM contact_company WHERE business_id = :business AND contact_id IN ${here}`).bind(group)] : []),
      db
        .prepare(
          `INSERT INTO contact_company (contact_id, business_id, company_id)
           SELECT p.contact_id, :business, o.contact_id FROM contact_bigin p
           JOIN contact_bigin o ON o.business_id = :business AND o.module = 'Accounts' AND o.bigin_id = p.company_bigin_id
           WHERE p.business_id = :business AND p.module = 'Contacts' AND ${module === "Contacts" ? "p" : "o"}.contact_id IN ${here}
           ON CONFLICT (contact_id) DO UPDATE SET company_id = excluded.company_id`,
        )
        .bind(group),
    ];
  });
}

/** On the schedule: goes on with a check or a copy that isn't finished, and starts the next pass while the copy is on. */
export async function continueCopy(db: BusinessDb, crm: Crm, clock: Clock) {
  if (!crm.ready) return;
  if (!(await openRun(db))) {
    if (!(await isOn(db))) return;
    const last = await lastRun(db, false);
    await newRun(db, false, last ? last.started_at - OVERLAP_MS : null, clock.now()).run();
  }
  for (let i = 0; i < PAGES_PER_RUN; i++) if (!(await copyPage(db, crm, clock))) break;
}

/** Nightly: forgets a check that nobody acted on, because it holds names and numbers. */
export async function forgetOldCheck(db: BusinessDb, now: number) {
  const check = await db.prepare("SELECT 1 FROM bigin_run WHERE business_id = :business AND trial = 1 AND started_at < ?").bind(now - KEEP_CHECK_MS).first();
  if (check) await db.batch(clearCheck(db));
}

const shownRun = (r: Run) => ({
  check: r.trial === 1, everything: r.since === null, companies: r.companies, people: r.people, added: r.added, changed: r.changed, linked: r.linked,
  same: r.same, skipped: r.skipped, startedAt: r.started_at, finishedAt: r.finished_at, lastError: r.last_error, lastErrorAt: r.last_error_at,
});

/** Numbers and emails that more than one contact has: from the check's own list, or from the contacts themselves. */
async function sharedDetails(db: BusinessDb, trial: boolean) {
  const all = trial
    ? "SELECT module, substr(key, instr(key, ':') + 1) AS value, bigin_id AS id, name FROM bigin_seen WHERE business_id = :business AND key NOT LIKE 'id:%'"
    : `SELECT c.kind AS module, p.e164 AS value, c.id, c.name FROM contact_phone p JOIN contact c ON c.id = p.contact_id WHERE p.e164 IS NOT NULL AND c.business_id = :business
       UNION SELECT kind, email, id, name FROM contact WHERE email IS NOT NULL AND business_id = :business`;
  const [total, shown] = (await db.batch([
    db.prepare(`SELECT COUNT(*) AS n FROM (SELECT 1 FROM (${all}) GROUP BY module, value HAVING COUNT(DISTINCT id) > 1)`),
    db
      .prepare(`SELECT value, json_group_array(json_object('id', id, 'name', name)) AS people FROM (${all}) GROUP BY module, value HAVING COUNT(DISTINCT id) > 1 ORDER BY COUNT(*) DESC, value LIMIT ?`)
      .bind(SHOWN),
  ])) as [D1Result<{ n: number }>, D1Result<{ value: string; people: string }>];
  return {
    total: total.results[0]!.n,
    rows: shown.results.map((r) => ({
      value: r.value,
      people: (JSON.parse(r.people) as { id: string; name: string }[]).slice(0, 10).map((p) => ({ name: p.name, contactId: trial ? null : p.id })),
      more: Math.max(0, (JSON.parse(r.people) as unknown[]).length - 10),
    })),
  };
}

async function report(db: BusinessDb, trial: boolean) {
  const [totals, rows] = (await db.batch([
    db.prepare("SELECT reason, COUNT(*) AS n FROM bigin_note WHERE business_id = :business AND trial = ? GROUP BY reason").bind(trial ? 1 : 0),
    db
      .prepare(
        `SELECT reason, module, name, detail FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY reason ORDER BY name, bigin_id) AS nr FROM bigin_note WHERE business_id = :business AND trial = ?)
         WHERE nr <= ? ORDER BY name`,
      )
      .bind(trial ? 1 : 0, SHOWN),
  ])) as [D1Result<{ reason: Reason; n: number }>, D1Result<{ reason: Reason; module: BiginModule; name: string; detail: string }>];
  const of = (reason: Reason) => ({
    total: totals.results.find((t) => t.reason === reason)?.n ?? 0,
    rows: rows.results.filter((r) => r.reason === reason).map((r) => ({ name: r.name, company: r.module === "Accounts", detail: r.detail })),
  });
  return { check: trial, twoMatches: of("two_matches"), matches: of("match"), numbers: of("check_number"), noName: of("no_name"), shared: await sharedDetails(db, trial) };
}

/** Owner-only: check what a copy from Bigin would do, start it, and see how it goes. */
export function biginCopyRoutes() {
  const r = new Hono<AppContext>();
  r.use(requireOwner);

  const view = async (db: BusinessDb, crm: Crm) => {
    const [on, open, check, copy, copied] = await Promise.all([
      isOn(db), openRun(db), lastRun(db, true), lastRun(db, false),
      db
        .prepare("SELECT COUNT(*) FILTER (WHERE module = 'Accounts') AS companies, COUNT(*) FILTER (WHERE module = 'Contacts') AS people FROM contact_bigin WHERE business_id = :business")
        .first<{ companies: number; people: number }>(),
    ]);
    const last = on ? copy : check;
    return {
      connected: crm.ready, on, copied,
      running: open && shownRun(open),
      last: last && shownRun(last),
      report: last ? await report(db, !on) : null,
    };
  };

  r.get("/", async (c) => c.json(await view(c.var.db, c.var.deps.crm)));

  r.post("/:action{check|step|start|stop}", async (c) => {
    const { db, deps } = c.var;
    const now = deps.clock.now();
    const action = c.req.param("action");
    const refuse = (error: string) => c.json({ error }, 409);
    if (action !== "stop" && !deps.crm.ready) return refuse("bigin_not_connected");
    const [on, open] = await Promise.all([isOn(db), openRun(db)]);

    if (action === "check") {
      if (on) return refuse("copy_is_on");
      if (!open) await db.batch([...clearCheck(db), newRun(db, true, null, now)]);
    } else if (action === "step") {
      // While the owner is looking, the screen asks for one page after the other instead of waiting for the schedule.
      await copyPage(db, deps.crm, deps.clock);
    } else if (action === "start") {
      if (open) return refuse("still_running");
      // Started again while it is on, it reads everything once more: that also picks up what a person has cleared up.
      if (!on && !(await lastRun(db, true))) return refuse("check_first");
      await db.batch([
        ...clearCheck(db),
        db.prepare("INSERT INTO app_setting (business_id, key, value) VALUES (:business, ?, ?) ON CONFLICT (business_id, key) DO NOTHING").bind(ON, String(now)),
        newRun(db, false, null, now),
      ]);
    } else {
      await db.batch([
        db.prepare("DELETE FROM app_setting WHERE key = ? AND business_id = :business").bind(ON),
        db.prepare("DELETE FROM bigin_run WHERE business_id = :business AND finished_at IS NULL"),
        ...clearCheck(db),
      ]);
    }
    return c.json(await view(db, deps.crm));
  });

  return r;
}
