import { Hono } from "hono";
import type { BiginModule } from "../domain/bigin-record";
import { FIRST_OWN_NUMBER, jobRef, parseJobRef } from "../domain/job-number";
import { OutsideSystemError, type Crm } from "./adapters";
import type { AppContext } from "./app";
import { requireOwner, requireRole } from "./auth";
import { copyIsBusy, copyIsOn, lastCopy, readEverything, turnCopyOff } from "./bigin-copy";
import { copier, type Reason } from "./bigin-jobs";
import type { BusinessDb } from "./business";
import { HIGHEST_IN_BIGIN } from "./job-numbers";
import { applyJobEvent, type Ctx } from "./jobs";

/**
 * The switch from Bigin to the app, on one day (#58, ADR 0030), and the way back.
 *
 * Until the switch the copy keeps the app the same as Bigin. The switch ends the copy for every record at once, the way that "Work on this job
 * here" does it for one job: `here_at` says since when. All that `here_at` of the switch marks can follow Bigin again when the business goes back.
 * Only the owner makes the switch, on the screen, after every check is green. Nothing else may call it.
 */

/** For how long after the switch the business can still go back. After that there is too much to type over. */
const GO_BACK_MS = 48 * 3_600_000;
/** Everything has to be read once in this time before the switch, and the last copy has to be this new. */
const READ_ALL_MS = 24 * 3_600_000;
const FRESH_MS = 3_600_000;
const MOST_JOBS = 500;

/** Records that didn't come across. The rest of what the copy notes is for a person to know, and loses nothing. */
const LEFT_OUT: Reason[] = ["no_job_number", "number_twice", "no_contact", "unknown_stage", "no_job", "two_matches"];

interface State {
  read_all_at: number | null;
  highest: number;
  left_out_ok: string | null;
  switched_at: number | null;
  switched_by: string | null;
  went_back_at: number | null;
}

/** Somebody changed the Job here since the switch. Takes the switch twice. */
const TOUCHED = (job: string, copy: string) =>
  `(EXISTS (SELECT 1 FROM job_event e WHERE e.job_id = ${job} AND e.at >= ? AND e.kind != 'bigin') OR EXISTS (SELECT 1 FROM photo p WHERE p.business_id = :business AND p.job_id = ${job} AND p.added_at >= ? AND p.added_by != ${copy}))`;

/** Every open Job, with whether somebody went through it. That no longer counts once something from Bigin changed on it since. Takes the copier. */
const OPEN_JOBS = `
  SELECT j.id, j.number, j.status, j.appliance_type AS type, j.brand, j.service_line AS line, j.service_suburb AS suburb, j.partner_reference AS reference,
    cu.name AS at_address, pa.name AS billing, pt.name AS partner, bi.stage, v.date AS visit, COALESCE(vb.technician_name, tu.name) AS technician,
    EXISTS (SELECT 1 FROM bigin_note n WHERE n.business_id = :business AND n.trial = 0 AND n.module = 'Pipelines' AND n.bigin_id = bi.bigin_id AND n.reason = 'job_deleted') AS deleted,
    ku.name AS by_name, k.checked_at AS at,
    k.job_id IS NOT NULL AND k.checked_at >= MAX(COALESCE(bi.copied_at, 0), COALESCE(cb.copied_at, 0),
      COALESCE((SELECT MAX(b.copied_at) FROM visit o JOIN visit_bigin b ON b.visit_id = o.id WHERE o.job_id = j.id), 0),
      COALESCE((SELECT MAX(e.at) FROM job_event e WHERE e.job_id = j.id AND e.by_user = ?), 0)) AS checked
  FROM job j JOIN contact cu ON cu.id = j.customer_id JOIN contact pa ON pa.id = j.payer_id LEFT JOIN partner pt ON pt.id = j.partner_id
    LEFT JOIN job_bigin bi ON bi.job_id = j.id LEFT JOIN contact_bigin cb ON cb.contact_id = j.customer_id
    LEFT JOIN visit v ON v.id = (SELECT id FROM visit WHERE job_id = j.id AND status != 'Done' ORDER BY date, position LIMIT 1) LEFT JOIN visit_bigin vb ON vb.visit_id = v.id LEFT JOIN app_user tu ON tu.id = v.technician_id
    LEFT JOIN job_checked k ON k.job_id = j.id LEFT JOIN app_user ku ON ku.id = k.checked_by
  WHERE j.business_id = :business AND j.status != 'Closed'`;

const countOpen = async (db: BusinessDb) =>
  (await db.prepare(`SELECT COUNT(*) AS total, COALESCE(SUM(checked), 0) AS checked FROM (${OPEN_JOBS})`).bind(copier(db)).first<{ total: number; checked: number }>())!;

const stateOf = (db: BusinessDb) => db.prepare("SELECT * FROM bigin_switch WHERE business_id = :business").first<State>();
const isSwitched = (s: State | null) => s !== null && s.switched_at !== null && s.went_back_at === null;
/** Whether the business works in the app, and whether it can still go back to Bigin. */
export async function switchState(db: BusinessDb, now: number) {
  const s = await stateOf(db);
  const switched = isSwitched(s);
  return { switched, canGoBack: switched && now <= s!.switched_at! + GO_BACK_MS };
}

/** After going back: what was done here in the meantime, and has to be typed into Bigin. */
async function toPutBack(db: BusinessDb, s: State | null) {
  if (!s?.switched_at || s.went_back_at === null) return { jobs: [], contacts: [] };
  const [jobs, contacts] = (await db.batch([
    db
      .prepare(
        `SELECT j.id, j.number, cu.name, b.job_id IS NULL AS is_new FROM job j JOIN contact cu ON cu.id = j.customer_id LEFT JOIN job_bigin b ON b.job_id = j.id
         WHERE j.business_id = :business AND (b.here_at = ?1 OR (b.job_id IS NULL AND j.created_at >= ?1 AND j.created_at < ?2 AND j.status != 'Closed')) ORDER BY j.number`,
      )
      .bind(s.switched_at, s.went_back_at),
    db.prepare("SELECT c.id, c.name FROM contact_bigin b JOIN contact c ON c.id = b.contact_id WHERE b.business_id = :business AND b.here_at = ? ORDER BY c.name").bind(s.switched_at),
  ])) as [D1Result<{ id: string; number: number; name: string; is_new: number }>, D1Result<{ id: string; name: string }>];
  return { jobs: jobs.results.map((j) => ({ id: j.id, number: j.number, name: j.name, isNew: j.is_new === 1 })), contacts: contacts.results };
}

async function look(db: BusinessDb, crm: Crm, now: number) {
  const [s, on, busy, last, jobs, leftOut, numbers] = await Promise.all([
    stateOf(db), copyIsOn(db), copyIsBusy(db), lastCopy(db), countOpen(db),
    db
      .prepare("SELECT reason, COUNT(*) AS n FROM bigin_note WHERE business_id = :business AND trial = 0 AND reason IN (SELECT value FROM json_each(?)) GROUP BY reason ORDER BY reason")
      .bind(JSON.stringify(LEFT_OUT))
      .all<{ reason: Reason; n: number }>(),
    db
      .prepare(`SELECT ${HIGHEST_IN_BIGIN} AS highest, (SELECT COUNT(*) FROM job WHERE business_id = :business AND number >= ${FIRST_OWN_NUMBER}) AS own`)
      .first<{ highest: number; own: number }>(),
  ]);
  const { highest, own } = numbers!;
  const holder = await db.prepare("SELECT 1 FROM job WHERE business_id = :business AND number = ?").bind(highest).first();
  const putBack = await toPutBack(db, s);
  /** What is left out now, in a word, so that a yes to it no longer counts when that changes. */
  const words = leftOut.results.map((r) => `${r.reason}:${r.n}`).join(",");
  const switched = isSwitched(s);
  const checks = {
    copy: crm.ready && on && !busy && last !== null && last.last_error === null && now - last.finished_at! <= FRESH_MS && s?.read_all_at != null && now - s.read_all_at <= READ_ALL_MS,
    leftOut: words === "" || s?.left_out_ok === words,
    jobs: jobs.checked === jobs.total,
    number: highest > 0,
    putBack: putBack.jobs.length + putBack.contacts.length === 0,
  };
  return {
    connected: crm.ready,
    checks,
    ready: !switched && Object.values(checks).every(Boolean),
    copy: { on, busy, finishedAt: last?.finished_at ?? null, startedAt: last?.started_at ?? null, readAllAt: s?.read_all_at ?? null, error: last?.last_error ?? null },
    leftOut: { words, accepted: words !== "" && s?.left_out_ok === words, rows: leftOut.results },
    jobs,
    number: { highest: highest || null, isHere: holder !== null, next: highest + 1, own },
    switched: switched ? { at: s!.switched_at!, by: s!.switched_by, canGoBackUntil: s!.switched_at! + GO_BACK_MS } : null,
    wentBackAt: s?.went_back_at ?? null,
    putBack,
  };
}
type View = Awaited<ReturnType<typeof look>>;

/** Whether anything was added or changed in Bigin since the last copy began. */
async function changedInBigin(crm: Crm, since: number) {
  for (const module of ["Pipelines", "Events", "Contacts", "Accounts"] satisfies BiginModule[]) if ((await crm.page(module, { since, token: null })).records.length > 0) return true;
  return false;
}

function makeSwitch(db: BusinessDb, v: View, userId: string, userName: string, now: number) {
  return db.batch([
    db
      .prepare("UPDATE bigin_switch SET switched_at = ?, switched_by = ?, went_back_at = NULL, highest = ? WHERE business_id = :business AND (switched_at IS NULL OR went_back_at IS NOT NULL)")
      .bind(now, userName, v.number.highest),
    db
      .prepare(
        `INSERT INTO job_event (id, job_id, at, by_user, from_status, to_status, note, kind)
         SELECT lower(hex(randomblob(16))), j.id, ?, ?, j.status, j.status, 'Switched from Bigin. Worked on here from now on', 'bigin'
         FROM job j JOIN job_bigin b ON b.job_id = j.id WHERE j.business_id = :business AND j.status != 'Closed' AND b.here_at IS NULL`,
      )
      .bind(now, userId),
    db.prepare("UPDATE job_bigin SET here_at = ? WHERE business_id = :business AND here_at IS NULL").bind(now),
    db.prepare("UPDATE contact_bigin SET here_at = ? WHERE business_id = :business AND here_at IS NULL").bind(now),
    turnCopyOff(db),
  ]);
}

/**
 * Back to Bigin. What nobody touched follows Bigin again. What was changed here stays as it is, and is listed, until somebody has typed it
 * into Bigin. A job that was made here gives its number back, because Bigin will give out the same one.
 */
function goBack(db: BusinessDb, at: number, userId: string, now: number) {
  const madeHere = `j.business_id = :business AND j.created_at >= ? AND j.number < ${FIRST_OWN_NUMBER} AND NOT EXISTS (SELECT 1 FROM job_bigin b WHERE b.job_id = j.id)`;
  return db.batch([
    db.prepare(`UPDATE job_bigin SET here_at = NULL WHERE business_id = :business AND here_at = ? AND NOT ${TOUCHED("job_bigin.job_id", "?")}`).bind(at, at, at, copier(db)),
    db.prepare("UPDATE contact_bigin SET here_at = NULL WHERE business_id = :business AND here_at = ? AND NOT EXISTS (SELECT 1 FROM contact_event e WHERE e.contact_id = contact_bigin.contact_id AND e.at >= ?)").bind(at, at),
    db
      .prepare(
        `INSERT INTO job_event (id, job_id, at, by_user, from_status, to_status, note, kind)
         SELECT lower(hex(randomblob(16))), j.id, ?, ?, j.status, j.status, 'Back to Bigin. This job was AR' || j.number || ' until now', 'bigin' FROM job j WHERE ${madeHere}`,
      )
      .bind(now, userId, at),
    db
      .prepare(
        `UPDATE job SET number = n.number FROM (
           SELECT j.id, (SELECT COALESCE(MAX(number), ${FIRST_OWN_NUMBER - 1}) FROM job WHERE business_id = :business AND number >= ${FIRST_OWN_NUMBER}) + ROW_NUMBER() OVER (ORDER BY j.number) AS number
           FROM job j WHERE ${madeHere}) n WHERE job.id = n.id AND job.business_id = :business`,
      )
      .bind(at),
    db.prepare("DELETE FROM job_checked WHERE business_id = :business"),
    db.prepare("UPDATE bigin_switch SET went_back_at = ?, left_out_ok = NULL, read_all_at = NULL WHERE business_id = :business").bind(now),
    ...readEverything(db, now),
  ]);
}

/** Somebody typed what was done here into Bigin. From now on this job is what Bigin says again. */
async function jobIsInBigin(c: Ctx, id: string, at: number) {
  const db = c.var.db;
  const mine = "SELECT v.id FROM visit v WHERE v.job_id = ? AND v.business_id = :business AND v.status = 'Planned' AND v.created_at >= ? AND NOT EXISTS (SELECT 1 FROM visit_bigin b WHERE b.visit_id = v.id)";
  await db.batch([
    // A visit that was booked here comes back from Bigin as its own.
    ...["photo", "part_event"].map((table) => db.prepare(`UPDATE ${table} SET visit_id = NULL WHERE business_id = :business AND visit_id IN (${mine})`).bind(id, at)),
    db.prepare(`DELETE FROM visit WHERE business_id = :business AND id IN (${mine})`).bind(id, at),
    db.prepare("UPDATE visit_bigin SET hash = '' WHERE business_id = :business AND visit_id IN (SELECT id FROM visit WHERE job_id = ?)").bind(id),
    db.prepare("UPDATE job_bigin SET here_at = NULL, hash = '' WHERE business_id = :business AND job_id = ? AND here_at = ?").bind(id, at),
  ]);
}

export function switchRoutes() {
  const r = new Hono<AppContext>();
  r.use(requireRole("office"));

  /** The open jobs, those that still need somebody to look first. */
  r.get("/jobs", async (c) => {
    const db = c.var.db;
    const [{ results }, count, s] = await Promise.all([
      db.prepare(`SELECT * FROM (${OPEN_JOBS}) ORDER BY checked, number LIMIT ?`).bind(copier(db), MOST_JOBS).all<{
        id: string; number: number; status: string; type: string; brand: string | null; line: string; suburb: string; reference: string | null; at_address: string; billing: string;
        partner: string | null; stage: string | null; visit: string | null; technician: string | null; deleted: number; by_name: string | null; at: number | null; checked: number;
      }>(),
      countOpen(db),
      stateOf(db),
    ]);
    return c.json({
      ...count,
      switched: isSwitched(s),
      jobs: results.map((j) => ({
        id: j.id, number: j.number, status: j.status, appliance: { type: j.type, brand: j.brand }, address: [j.line, j.suburb].filter(Boolean).join(", "), atAddress: j.at_address,
        billing: j.billing === j.at_address ? null : j.billing, partner: j.partner, reference: j.reference, stage: j.stage, visit: j.visit, technician: j.technician,
        deletedInBigin: j.deleted === 1, checked: j.checked === 1, by: j.by_name, at: j.at,
      })),
    });
  });

  /** Somebody went through a job, or takes that back. */
  r.put("/jobs/:id", async (c) => {
    const db = c.var.db;
    const id = c.req.param("id");
    const b = ((await c.req.json().catch(() => null)) ?? {}) as { checked?: unknown };
    if (!(await db.prepare("SELECT 1 FROM job WHERE id = ? AND business_id = :business").bind(id).first())) return c.json({ error: "not_found" }, 404);
    await (b.checked === true
      ? db
          .prepare("INSERT INTO job_checked (job_id, business_id, checked_by, checked_at) VALUES (?, :business, ?, ?) ON CONFLICT (job_id) DO UPDATE SET checked_by = excluded.checked_by, checked_at = excluded.checked_at")
          .bind(id, c.var.user.id, c.var.deps.clock.now())
      : db.prepare("DELETE FROM job_checked WHERE job_id = ? AND business_id = :business").bind(id)
    ).run();
    return c.json(await countOpen(db));
  });

  r.use(requireOwner);
  r.get("/", async (c) => c.json(await look(c.var.db, c.var.deps.crm, c.var.deps.clock.now())));

  r.post("/:action{leave-out|go|back|in-bigin}", async (c) => {
    const { db, deps, user } = c.var;
    const now = deps.clock.now();
    const action = c.req.param("action");
    const b = ((await c.req.json().catch(() => null)) ?? {}) as { words?: unknown; number?: unknown; job?: unknown; contact?: unknown };
    const refuse = (error: string) => c.json({ error }, 409);
    const v = await look(db, deps.crm, now);

    if (action === "leave-out") {
      if (b.words !== v.leftOut.words) return refuse("changed_meanwhile");
      await db.prepare("INSERT INTO bigin_switch (business_id, left_out_ok) VALUES (:business, ?) ON CONFLICT (business_id) DO UPDATE SET left_out_ok = excluded.left_out_ok").bind(v.leftOut.words).run();
    } else if (action === "go") {
      if (v.switched) return refuse("already_switched");
      if (!v.ready) return refuse("not_ready");
      // Typed over from Bigin's own screen, so that a wrong number is seen before the first job gets it.
      if (typeof b.number !== "string" || parseJobRef(b.number.replace(/\s/g, "")) !== v.number.highest) return refuse("other_number");
      try {
        if (await changedInBigin(deps.crm, v.copy.startedAt!)) return refuse("changed_in_bigin");
      } catch (e) {
        if (e instanceof OutsideSystemError) return refuse("bigin_unreachable");
        throw e;
      }
      await makeSwitch(db, v, user.id, user.name, now);
    } else if (action === "back") {
      if (!v.switched) return refuse("not_switched");
      if (now > v.switched.canGoBackUntil) return refuse("too_late");
      await goBack(db, v.switched.at, user.id, now);
    } else {
      const at = (await stateOf(db))?.switched_at;
      const job = v.putBack.jobs.find((j) => j.id === b.job);
      const contact = v.putBack.contacts.find((p) => p.id === b.contact);
      if (!at || (!job && !contact)) return c.json({ error: "not_found" }, 404);
      if (contact) await db.prepare("UPDATE contact_bigin SET here_at = NULL, hash = '' WHERE business_id = :business AND contact_id = ? AND here_at = ?").bind(contact.id, at).run();
      else if (!job!.isNew) await jobIsInBigin(c as unknown as Ctx, job!.id, at);
      else {
        const done = await applyJobEvent(c as unknown as Ctx, job!.id, { type: "movedByHand", to: "Closed", reason: "Cancelled" }, `${jobRef(job!.number)} is in Bigin now, under Bigin's own number`);
        if (!done.ok) return refuse(done.error);
      }
      // What Bigin says about it has to be read again, although nothing changed there since.
      await db.prepare("UPDATE bigin_switch SET read_all_at = NULL WHERE business_id = :business").run();
    }
    return c.json(await look(db, deps.crm, now));
  });

  return r;
}
