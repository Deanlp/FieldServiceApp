import { Hono } from "hono";
import { copiedContact, type BiginModule, type BiginRecord, type ContactModule, type CopiedContact } from "../domain/bigin-record";
import { isPhone } from "../domain/phone";
import { OutsideSystemError, type BiginPage, type Crm } from "./adapters";
import type { AppContext, Clock } from "./app";
import { requireOwner } from "./auth";
import { inGroups, json, planDeletedJobs, planDeletedVisits, planJobs, planVisits, settleDoing, type Note, type Plan, type Reason } from "./bigin-jobs";
import type { BusinessDb } from "./business";
import { phoneRow } from "./contacts";
import { SWITCHED } from "./job-numbers";
import { sha256Hex } from "./crypto";
import { testRecordsLeft } from "./test-records";
import { logProblem } from "./log";

/**
 * Copies contacts, companies, jobs and visits from Bigin until the switch (ADR 0015 and 0016). Bigin is only read.
 * This file runs the copy and does the contacts. Jobs and visits are in bigin-jobs.ts.
 *
 * One pass is a `bigin_run`: it goes through STEPS, a page at a time. A page's changes and the place
 * to go on from are saved together, so a pass that stops halfway goes on from there and nothing is done twice.
 * A check is the same pass, but it adds and changes nothing. The copy itself runs only after the owner
 * has seen a check and started it: then the schedule keeps it going.
 */

/** Jobs need their contacts and visits need their jobs, so those come first. What was deleted comes last, and a check leaves it out. */
const STEPS = ["Accounts", "Contacts", "Pipelines", "Events", "Deleted visits", "Deleted jobs"] as const;
type Step = (typeof STEPS)[number];
const LAST_OF_CHECK: Step = "Events";
/** What each step counts as read. */
const COUNTS_AS: Partial<Record<Step, "companies" | "people" | "jobs" | "visits">> = { Accounts: "companies", Contacts: "people", Pipelines: "jobs", Events: "visits" };
/** Bigin hides deleted records after 120 days, so there are never many pages of them. */
const MAX_DELETED_PAGES = 10;

/** The most queries that a page of each step takes, unless its texts are very long. */
const QUERIES: Record<Step, number> = { Accounts: 18, Contacts: 18, Pipelines: 15, Events: 12, "Deleted visits": 9, "Deleted jobs": 9 };
const EMPTY_PAGE_QUERIES = 3;
/** The smallest Cloudflare plan allows 50 queries in a scheduled run, and finding out what to do takes a few. A usual pass fits in two runs. */
const QUERIES_PER_RUN = 45;
/** Read a little more than what changed since the last pass, because Bigin's clock and ours may differ. */
const OVERLAP_MS = 10 * 60_000;
/** A page that takes longer than this has died, so that another may do it. */
const BUSY_MS = 2 * 60_000;
/** What a check read about clients isn't kept for longer than this. */
const KEEP_CHECK_MS = 7 * 86_400_000;
const ON = "bigin_copy_on";
/** The most rows of each kind that the report shows. The totals count them all. */
const SHOWN = 100;

interface Run {
  id: string;
  trial: number;
  since: number | null;
  /** The step it is at. */
  module: Step;
  page_token: string | null;
  page_token_expires_at: number | null;
  companies: number;
  people: number;
  jobs: number;
  visits: number;
  added: number;
  changed: number;
  linked: number;
  same: number;
  skipped: number;
  removed: number;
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

/** A contact here that has no Bigin record yet, so a Bigin record may turn out to be the same one. */
type Free = { key: string; id: string; name: string };
type Planned = CopiedContact & { contactId: string; hash: string };

/** One page as it came from Bigin. */
interface Read {
  records: BiginRecord[];
  /** Only for the steps that ask what was deleted. */
  deleted: string[];
  next: BiginPage["next"];
  /** Something that went wrong without stopping the copy. */
  problem?: OutsideSystemError;
}

async function readPage(crm: Crm, run: Run): Promise<Read> {
  if (run.module !== "Deleted visits" && run.module !== "Deleted jobs") return { ...(await crm.page(run.module, { since: run.since, token: run.page_token })), deleted: [] };
  const page = Number(run.page_token ?? 1);
  try {
    const { ids, more } = await crm.deleted(run.module === "Deleted visits" ? "Events" : "Pipelines", page);
    return { records: [], deleted: ids, next: more && page < MAX_DELETED_PAGES ? { token: String(page + 1), expiresAt: null } : null };
  } catch (e) {
    // Not worth stopping for: everything else has been copied by now.
    if (e instanceof OutsideSystemError && !e.retryable) return { records: [], deleted: [], next: null, problem: e };
    throw e;
  }
}

/** Where the copy goes on, or null when it is done or had to stop, and what the page took. */
type Went = { next: Step | null; queries: number };
const STOPPED: Went = { next: null, queries: 0 };

/** Does one page of the open run, if there is one and nobody else is at it. */
export async function copyPage(db: BusinessDb, crm: Crm, clock: Clock): Promise<Went> {
  const run = await db
    .prepare("UPDATE bigin_run SET busy_until = ? WHERE business_id = :business AND finished_at IS NULL AND (busy_until IS NULL OR busy_until <= ?) RETURNING *")
    .bind(clock.now() + BUSY_MS, clock.now())
    .first<Run>();
  if (!run) return STOPPED;
  try {
    // The way to the next page is good for a day. After a longer stop it starts at the first page again.
    const expired = run.page_token !== null && run.page_token_expires_at !== null && run.page_token_expires_at <= clock.now();
    if (expired) {
      await db.batch(fromTheStart(db, run));
      return { next: "Accounts", queries: EMPTY_PAGE_QUERIES };
    }
    return await savePage(db, run, await readPage(crm, run), clock.now());
  } catch (e) {
    const known = e instanceof OutsideSystemError;
    if (!known) logProblem("The copy from Bigin stopped", e);
    // Bigin may refuse an old page token. Without one the pass can always go on.
    if (known && !e.retryable && run.page_token) await db.batch(fromTheStart(db, run));
    await db
      .prepare("UPDATE bigin_run SET busy_until = NULL, last_error = ?, last_error_at = ? WHERE id = ? AND business_id = :business")
      .bind(known ? e.message.slice(0, 300) : "Something went wrong in the app", clock.now(), run.id)
      .run();
    return STOPPED;
  }
}

const fromTheStart = (db: BusinessDb, run: Run) => [
  db
    .prepare(
      `UPDATE bigin_run SET module = 'Accounts', page_token = NULL, page_token_expires_at = NULL, busy_until = NULL,
         companies = 0, people = 0, jobs = 0, visits = 0, added = 0, changed = 0, linked = 0, same = 0, skipped = 0, removed = 0, highest = 0 WHERE id = ? AND business_id = :business`,
    )
    .bind(run.id),
  ...(run.trial ? [clearNotes(db, true), clearSeen(db)] : []),
];

async function savePage(db: BusinessDb, run: Run, page: Read, now: number): Promise<Went> {
  const step = run.module;
  const trial = run.trial === 1;
  const empty = page.records.length + page.deleted.length === 0;
  const plan = empty
    ? null
    : step === "Accounts" || step === "Contacts" ? await planContacts(db, trial, step, page.records, now)
    : step === "Pipelines" ? await planJobs(db, trial, page.records, now)
    : step === "Events" ? await planVisits(db, trial, page.records, now)
    : step === "Deleted visits" ? await planDeletedVisits(db, page.deleted)
    : await planDeletedJobs(db, page.deleted);

  const ends = !page.next && step === (trial ? LAST_OF_CHECK : STEPS.at(-1));
  const next = page.next ? step : ends ? null : STEPS[STEPS.indexOf(step) + 1]!;
  const writes: D1PreparedStatement[] = [];
  if (plan) {
    const module: BiginModule = step === "Deleted visits" ? "Events" : step === "Deleted jobs" ? "Pipelines" : step;
    writes.push(
      ...plan.writes,
      db.prepare("DELETE FROM bigin_note WHERE business_id = :business AND trial = ? AND module = ? AND bigin_id IN (SELECT value FROM json_each(?))").bind(run.trial, module, json(plan.read)),
    );
    if (plan.notes.length > 0) {
      writes.push(
        db
          .prepare(
            `INSERT INTO bigin_note (business_id, trial, module, bigin_id, reason, name, detail)
             SELECT :business, ?, ?, value->>'biginId', value->>'reason', value->>'name', value->>'detail' FROM json_each(?)`,
          )
          .bind(run.trial, module, json(plan.notes)),
      );
    }
  }
  if (ends && !trial) writes.push(...settleDoing(db, now));
  const count = { added: 0, changed: 0, linked: 0, same: 0, skipped: 0, removed: 0, ...plan?.count };
  const readAs = COUNTS_AS[step];
  writes.push(
    db
      .prepare(
        `UPDATE bigin_run SET module = ?, page_token = ?, page_token_expires_at = ?, busy_until = NULL, last_error = ?, last_error_at = ?, finished_at = ?,
           ${readAs ? `${readAs} = ${readAs} + ?, ` : ""}added = added + ?, changed = changed + ?, linked = linked + ?, same = same + ?, skipped = skipped + ?, removed = removed + ?, highest = MAX(highest, ?)
         WHERE id = ? AND business_id = :business`,
      )
      .bind(
        next ?? step, page.next?.token ?? null, page.next?.expiresAt ?? null, page.problem?.message.slice(0, 300) ?? null, page.problem ? now : null, next ? null : now,
        ...(readAs ? [plan?.read.length ?? 0] : []), count.added, count.changed, count.linked, count.same, count.skipped, count.removed, plan?.highest ?? 0, run.id,
      ),
  );
  if (ends && !trial) {
    // The switch needs to know when everything was last read, and the highest job number in Bigin.
    writes.push(
      db
        .prepare(
          `INSERT INTO bigin_switch (business_id, read_all_at, highest) SELECT business_id, iif(since IS NULL, started_at, NULL), highest FROM bigin_run WHERE id = ? AND business_id = :business
           ON CONFLICT (business_id) DO UPDATE SET read_all_at = COALESCE(excluded.read_all_at, read_all_at), highest = iif(excluded.read_all_at IS NULL, MAX(highest, excluded.highest), excluded.highest)`,
        )
        .bind(run.id),
    );
  }
  if (ends) {
    writes.push(db.prepare("DELETE FROM bigin_run WHERE business_id = :business AND trial = ? AND id != ?").bind(run.trial, run.id));
    // Of what a check read, only numbers and emails that more than one record has are still needed.
    if (trial) {
      writes.push(
        db.prepare(
          `DELETE FROM bigin_seen WHERE business_id = :business AND (module NOT IN ('Accounts', 'Contacts') OR NOT EXISTS (
             SELECT 1 FROM bigin_seen o WHERE o.business_id = :business AND o.module = bigin_seen.module AND o.key = bigin_seen.key AND o.bigin_id != bigin_seen.bigin_id))`,
        ),
      );
    }
  }
  await db.batch(writes);
  return { next, queries: empty ? EMPTY_PAGE_QUERIES : QUERIES[step] };
}

async function planContacts(db: BusinessDb, trial: boolean, module: ContactModule, page: BiginRecord[], now: number): Promise<Plan> {
  const kind = module === "Contacts" ? "person" : "organisation";
  const records = page.map((r) => copiedContact(module, r));

  const ids = json(records.map((r) => r.biginId));
  const [links, byPhone, byEmail, seen] = (await db.batch([
    db.prepare("SELECT bigin_id, contact_id, hash, here_at FROM contact_bigin WHERE business_id = :business AND module = ? AND bigin_id IN (SELECT value FROM json_each(?))").bind(module, ids),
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
  ])) as [D1Result<{ bigin_id: string; contact_id: string; hash: string; here_at: number | null }>, D1Result<Free>, D1Result<Free>, D1Result<{ bigin_id: string }>];

  const linkOf = new Map(links.results.map((l) => [l.bigin_id, l]));
  const free = [...byPhone.results, ...byEmail.results];
  const done = new Set(seen.results.map((s) => s.bigin_id)); // a check may meet a record twice, when it changed meanwhile
  const taken = new Set<string>();
  const count = { added: 0, changed: 0, linked: 0, same: 0, skipped: 0 };
  const save: Planned[] = [];
  const notes: Note[] = [];
  const read: CopiedContact[] = [];

  for (const r of records) {
    if (done.has(r.biginId)) continue;
    done.add(r.biginId);
    read.push(r);
    const link = linkOf.get(r.biginId);
    if (link?.here_at) {
      count.same++;
      continue;
    }
    const note = (reason: Reason, detail: string) => notes.push({ biginId: r.biginId, name: r.name, reason, detail });
    if (!r.name) {
      r.name = r.email ?? r.phones[0] ?? "No name";
      note("no_name", "");
    }
    const wrong = r.phones.filter((p) => !isPhone(p));
    if (wrong.length > 0) note("check_number", wrong.join(", "));

    const hash = await sha256Hex(JSON.stringify(r));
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
  return { read: read.map((r) => r.biginId), count, notes, writes: trial ? rememberSeen(db, module, read) : saveContacts(db, module, save, now) };
}

function rememberSeen(db: BusinessDb, module: ContactModule, read: CopiedContact[]): D1PreparedStatement[] {
  const rows = read.flatMap(({ biginId, name, phones, email }) =>
    [`id:${biginId}`, ...phones.filter(isPhone).map((p) => `phone:${p}`), ...(email ? [`email:${email}`] : [])].map((key) => ({ key, biginId, name })),
  );
  return [...inGroups(rows)].map((group) =>
    db
      .prepare("INSERT OR IGNORE INTO bigin_seen (business_id, module, key, bigin_id, name) SELECT :business, ?, value->>'key', value->>'biginId', value->>'name' FROM json_each(?)")
      .bind(module, group),
  );
}

/** Adds new contacts and brings linked ones up to date. Until the switch Bigin is right wherever the two differ (ADR 0006). */
function saveContacts(db: BusinessDb, module: ContactModule, contacts: Planned[], now: number): D1PreparedStatement[] {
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
      // A copied job has the address of its contact, so an address that is put right in Bigin gets to its open jobs too.
      db
        .prepare(
          `UPDATE job SET service_line = COALESCE((SELECT line FROM contact_address WHERE contact_id = job.customer_id AND position = 0), ''),
             service_suburb = COALESCE((SELECT suburb FROM contact_address WHERE contact_id = job.customer_id AND position = 0), '')
           WHERE business_id = :business AND customer_id IN ${here} AND status != 'Closed' AND id IN (SELECT job_id FROM job_bigin WHERE business_id = :business AND here_at IS NULL)`,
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

/** Whether a pass is going on. */
export const copyIsBusy = async (db: BusinessDb) => (await openRun(db)) !== null;
/** Turns the copy on, or keeps it on, and reads everything in Bigin once more. Only while no pass is going on. */
export const readEverything = (db: BusinessDb, now: number) => [
  ...clearCheck(db),
  db.prepare("INSERT INTO app_setting (business_id, key, value) VALUES (:business, ?, ?) ON CONFLICT (business_id, key) DO NOTHING").bind(ON, String(now)),
  newRun(db, false, null, now),
];
export const turnCopyOff = (db: BusinessDb) => db.prepare("DELETE FROM app_setting WHERE key = ? AND business_id = :business").bind(ON);
export const copyIsOn = isOn;
/** The last copy that went to the end. */
export const lastCopy = (db: BusinessDb) => lastRun(db, false);
const isSwitched = async (db: BusinessDb) => (await db.prepare(`SELECT ${SWITCHED} AS yes`).first<{ yes: number }>())!.yes === 1;

/** On the schedule: goes on with a check or a copy that isn't finished, and starts the next pass while the copy is on. */
export async function continueCopy(db: BusinessDb, crm: Crm, clock: Clock) {
  if (!crm.ready) return;
  if (!(await openRun(db))) {
    if (!(await isOn(db))) return;
    const last = await lastRun(db, false);
    await newRun(db, false, last ? last.started_at - OVERLAP_MS : null, clock.now()).run();
  }
  let left = QUERIES_PER_RUN;
  do {
    const { next, queries } = await copyPage(db, crm, clock);
    if (!next) break;
    left -= queries;
    if (left < QUERIES[next]) break;
  } while (true);
}

/** Nightly: forgets a check that nobody acted on, because it holds names and numbers. */
export async function forgetOldCheck(db: BusinessDb, now: number) {
  const check = await db.prepare("SELECT 1 FROM bigin_run WHERE business_id = :business AND trial = 1 AND started_at < ?").bind(now - KEEP_CHECK_MS).first();
  if (check) await db.batch(clearCheck(db));
}

const shownRun = (r: Run) => ({
  check: r.trial === 1, everything: r.since === null, companies: r.companies, people: r.people, jobs: r.jobs, visits: r.visits, added: r.added, changed: r.changed, linked: r.linked,
  same: r.same, skipped: r.skipped, removed: r.removed, startedAt: r.started_at, finishedAt: r.finished_at, lastError: r.last_error, lastErrorAt: r.last_error_at,
});

/** Numbers and emails that more than one contact has: from the check's own list, or from the contacts themselves. */
async function sharedDetails(db: BusinessDb, trial: boolean) {
  const all = trial
    ? "SELECT module, substr(key, instr(key, ':') + 1) AS value, bigin_id AS id, name FROM bigin_seen WHERE business_id = :business AND module IN ('Accounts', 'Contacts') AND key NOT LIKE 'id:%'"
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

/** Reasons that many records share: the report says how many jobs or visits each word in Bigin concerns, and not which. */
const BY_WORD = "('unknown_stage', 'unknown_partner', 'unknown_technician')";

async function report(db: BusinessDb, trial: boolean) {
  const nr = trial ? 1 : 0;
  const [totals, rows, words] = (await db.batch([
    db.prepare("SELECT reason, COUNT(*) AS n FROM bigin_note WHERE business_id = :business AND trial = ? GROUP BY reason").bind(nr),
    db
      .prepare(
        `SELECT reason, module, name, detail FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY reason ORDER BY name, bigin_id) AS nr FROM bigin_note WHERE business_id = :business AND trial = ? AND reason NOT IN ${BY_WORD})
         WHERE nr <= ? ORDER BY name`,
      )
      .bind(nr, SHOWN),
    db.prepare(`SELECT reason, detail AS word, COUNT(*) AS n FROM bigin_note WHERE business_id = :business AND trial = ? AND reason IN ${BY_WORD} GROUP BY reason, detail ORDER BY n DESC, detail LIMIT ?`).bind(nr, SHOWN),
  ])) as [D1Result<{ reason: Reason; n: number }>, D1Result<{ reason: Reason; module: BiginModule; name: string; detail: string }>, D1Result<{ reason: Reason; word: string; n: number }>];
  const total = (reason: Reason) => totals.results.find((t) => t.reason === reason)?.n ?? 0;
  const of = (reason: Reason) => ({
    total: total(reason),
    rows: rows.results.filter((r) => r.reason === reason).map((r) => ({ name: r.name, company: r.module === "Accounts", detail: r.detail })),
  });
  const byWord = (reason: Reason) => ({ total: total(reason), rows: words.results.filter((w) => w.reason === reason).map(({ word, n }) => ({ word, count: n })) });
  return {
    check: trial, twoMatches: of("two_matches"), matches: of("match"), numbers: of("check_number"), noName: of("no_name"), shared: await sharedDetails(db, trial),
    noJobNumber: of("no_job_number"), numberTwice: of("number_twice"), noContact: of("no_contact"), unknownStage: byWord("unknown_stage"), unknownPartner: byWord("unknown_partner"),
    jobDeleted: of("job_deleted"), noJob: of("no_job"), unknownTechnician: byWord("unknown_technician"),
  };
}

/** Owner-only: check what a copy from Bigin would do, start it, and see how it goes. */
export function biginCopyRoutes() {
  const r = new Hono<AppContext>();
  r.use(requireOwner);

  const view = async (db: BusinessDb, crm: Crm) => {
    const [switched, on, open, check, copy, contacts, work] = await Promise.all([
      isSwitched(db),
      isOn(db), openRun(db), lastRun(db, true), lastRun(db, false),
      db
        .prepare("SELECT COUNT(*) FILTER (WHERE module = 'Accounts') AS companies, COUNT(*) FILTER (WHERE module = 'Contacts') AS people FROM contact_bigin WHERE business_id = :business")
        .first<{ companies: number; people: number }>(),
      db.prepare("SELECT (SELECT COUNT(*) FROM job_bigin WHERE business_id = :business) AS jobs, (SELECT COUNT(*) FROM visit_bigin WHERE business_id = :business) AS visits").first<{ jobs: number; visits: number }>(),
    ]);
    const last = on ? copy : check;
    return {
      connected: crm.ready, switched, on, copied: { ...contacts!, ...work! },
      running: open && shownRun(open),
      last: last && shownRun(last),
      report: last ? await report(db, !on) : null,
      /** They can't be cleared any more once the copy has started (ADR 0032). */
      testRecords: !on && (await testRecordsLeft(db)),
    };
  };

  r.get("/", async (c) => c.json(await view(c.var.db, c.var.deps.crm)));

  r.post("/:action{check|step|start|stop}", async (c) => {
    const { db, deps } = c.var;
    const now = deps.clock.now();
    const action = c.req.param("action");
    const refuse = (error: string) => c.json({ error }, 409);
    if (action !== "stop" && !deps.crm.ready) return refuse("bigin_not_connected");
    // After the switch nothing is copied any more (ADR 0030).
    if ((action === "check" || action === "start") && (await isSwitched(db))) return refuse("already_switched");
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
      await db.batch(readEverything(db, now));
    } else {
      await db.batch([
        turnCopyOff(db),
        db.prepare("DELETE FROM bigin_run WHERE business_id = :business AND finished_at IS NULL"),
        ...clearCheck(db),
      ]);
    }
    return c.json(await view(db, deps.crm));
  });

  return r;
}
