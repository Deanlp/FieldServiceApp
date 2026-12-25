import { Hono } from "hono";
import { technicianWords } from "../domain/bigin-job";
import { clientMessage, greetingName, MAX_MESSAGE, recipients, suggestedMessage, type MessageJob, type Role } from "../domain/client-messages";
import type { ClosingReason, JobStatus } from "../domain/job-lifecycle";
import { MESSAGE_KINDS, messageKind, type MessageKey } from "../domain/message-wording";
import { isSaPhone } from "../domain/phone";
import { numberToMessage } from "../domain/whatsapp";
import type { AppContext } from "./app";
import { requireRole } from "./auth";
import type { BusinessDb } from "./business";
import { jobIdOf, PARTS_NEEDED, type Ctx } from "./jobs";
import { capeTownDate } from "./my";
import { loadSettings } from "./settings";
import { TECHNICIAN_NAME } from "./sql";

/**
 * The client messages about a Job (#42). The app writes the text, and a person sends it from their own WhatsApp.
 * All it keeps is a note that the message was opened there, because it can't know whether it was sent.
 */

/** All that somebody who isn't in the Office may send, and only on a Job they have a Visit on. */
const TECHNICIANS_KINDS: readonly MessageKey[] = ["on-the-way", "finished"];

/** Somebody the message can go to. One person in both roles is there once, as the person at the address. */
interface Recipient {
  role: Role;
  id: string;
  name: string;
  phone: string | null;
}

interface Facts {
  job: MessageJob;
  brand: string | null;
  people: Recipient[];
}

type Row = {
  number: number; status: JobStatus; appliance_type: string; brand: string | null; fee_before_visit: number; outcome: ClosingReason | null; partner_name: string | null;
  customer_id: string; customer_name: string; customer_kind: string; payer_id: string; payer_name: string; payer_kind: string; parts_needed: number; part_status: string | null;
};

/** What the messages say about a Job. The gate code, prices and references are never read here. */
async function loadFacts(db: BusinessDb, jobId: string): Promise<Facts> {
  const [jobs, planned, done, orders, phones] = await db.batch<any>([
    db
      .prepare(
        `SELECT j.number, j.status, j.appliance_type, j.brand, j.fee_before_visit, j.outcome, pt.name AS partner_name, ${PARTS_NEEDED} AS parts_needed, bi.part_status,
           cu.id AS customer_id, cu.name AS customer_name, cu.kind AS customer_kind, pa.id AS payer_id, pa.name AS payer_name, pa.kind AS payer_kind
         FROM job j JOIN contact cu ON cu.id = j.customer_id JOIN contact pa ON pa.id = j.payer_id
         LEFT JOIN partner pt ON pt.id = j.partner_id LEFT JOIN job_bigin bi ON bi.job_id = j.id WHERE j.id = ? AND j.business_id = :business`,
      )
      .bind(jobId),
    db
      .prepare(`SELECT v.date, ${TECHNICIAN_NAME} AS technician FROM visit v JOIN app_user u ON u.id = v.technician_id WHERE v.job_id = ? AND v.status != 'Done' AND v.business_id = :business ORDER BY v.date, v.start_time`)
      .bind(jobId),
    db
      .prepare(
        `SELECT v.work_notes, EXISTS (SELECT 1 FROM visit_bigin WHERE visit_id = v.id) AS copied FROM visit v
         WHERE v.job_id = ? AND v.status = 'Done' AND v.business_id = :business ORDER BY v.date DESC, v.start_time DESC LIMIT 1`,
      )
      .bind(jobId),
    db.prepare("SELECT arrived_at IS NOT NULL AS arrived, expected_date AS expected FROM part_order WHERE job_id = ? AND business_id = :business").bind(jobId),
    db
      .prepare(
        `SELECT p.contact_id, COALESCE(p.e164, p.as_typed) AS phone FROM contact_phone p JOIN job j ON p.contact_id IN (j.customer_id, j.payer_id)
         WHERE j.id = ? AND j.business_id = :business ORDER BY p.position`,
      )
      .bind(jobId),
  ]);
  const j = jobs!.results[0] as Row;
  const last = done!.results[0] as { work_notes: string | null; copied: number } | undefined;
  const ordered = (orders!.results as { arrived: number; expected: string | null }[]).map((p) => ({ arrived: p.arrived === 1, expected: p.expected }));
  const phoneOf = (id: string) => numberToMessage((phones!.results as { contact_id: string; phone: string }[]).filter((p) => p.contact_id === id).map((p) => p.phone));
  return {
    job: {
      number: j.number, status: j.status, applianceType: j.appliance_type, partner: j.partner_name, clientPays: j.fee_before_visit === 1,
      atAddress: { id: j.customer_id, name: j.customer_name, isCompany: j.customer_kind === "organisation" },
      billing: { id: j.payer_id, name: j.payer_name, isCompany: j.payer_kind === "organisation" },
      planned: planned!.results as MessageJob["planned"],
      visited: last !== undefined,
      report: last?.work_notes ? (last.copied === 1 ? technicianWords(last.work_notes) : last.work_notes) : null,
      partsNeeded: j.parts_needed === 1,
      // Of a copied Job, Bigin says only that the parts are ordered, until a real order is saved here.
      parts: ordered.length === 0 && j.part_status === "Ordered" ? [{ arrived: false, expected: null }] : ordered,
      reason: j.outcome,
    },
    brand: j.brand,
    people: [
      { role: "atAddress" as const, id: j.customer_id, name: j.customer_name, phone: phoneOf(j.customer_id) },
      ...(j.payer_id === j.customer_id ? [] : [{ role: "billing" as const, id: j.payer_id, name: j.payer_name, phone: phoneOf(j.payer_id) }]),
    ],
  };
}

const today = (c: Ctx) => capeTownDate(c.var.deps.clock.now());

/** The messages that somebody can pick from, written for each person they can go to. */
async function choices(c: Ctx, { job, brand, people }: Facts, keys: readonly MessageKey[], suggested: MessageKey | null) {
  const settings = await loadSettings(c.var.db);
  return {
    number: job.number,
    appliance: { type: job.applianceType, brand },
    suggested,
    // "Job received" is enough here, because only the one that fits who pays is offered.
    kinds: MESSAGE_KINDS.filter((m) => keys.includes(m.key)).map((m) => {
      const to = recipients(m.key, job);
      return { key: m.key, label: m.label.split(",")[0]!, to: people.length === 1 ? ["atAddress"] : to };
    }),
    people: people.map(({ role, name, phone }) => ({
      role, name, phone,
      greeting: greetingName(job[role]),
      texts: Object.fromEntries(keys.map((key) => [key, clientMessage(key, job, settings, today(c), role)])),
    })),
  };
}

/** Notes on the Job that a message was opened in WhatsApp: which one, for whom, the final text, by whom and when. */
async function note(c: Ctx, jobId: string, keys: readonly MessageKey[]) {
  const db = c.var.db;
  const b = ((await c.req.json().catch(() => null)) ?? {}) as { kind?: unknown; to?: unknown; text?: unknown };
  const kind = messageKind(typeof b.kind === "string" ? b.kind : "");
  if (!kind) return c.json({ error: "unknown_message" }, 400);
  if (!keys.includes(kind.key as MessageKey)) return c.json({ error: "forbidden" }, 403);
  const text = typeof b.text === "string" ? b.text.replace(/\r\n/g, "\n").trim() : "";
  if (!text) return c.json({ error: "text_required" }, 400);
  if (text.length > MAX_MESSAGE) return c.json({ error: "text_too_long" }, 400);
  const to = (await loadFacts(db, jobId)).people.find((p) => p.role === b.to);
  if (!to) return c.json({ error: "unknown_recipient" }, 400);
  if (to.phone === null || !isSaPhone(to.phone)) return c.json({ error: "check_number" }, 400);
  await db
    .prepare("INSERT INTO client_message (id, business_id, job_id, kind, contact_id, to_name, to_phone, text, opened_at, opened_by) VALUES (?, :business, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(crypto.randomUUID(), jobId, kind.key, to.id, to.name, to.phone, text, c.var.deps.clock.now(), c.var.user.id)
    .run();
  return c.json({ ok: true }, 201);
}

/** For the Office: every message, on any Job. */
export function jobMessageRoutes() {
  const r = new Hono<AppContext>();
  r.use(requireRole("office"));

  /** The notes on the Job, newest first, and the message that fits where the Job stands. */
  r.get("/:id/messages", async (c) => {
    const id = await jobIdOf(c.var.db, c.req.param("id"));
    if (!id) return c.json({ error: "not_found" }, 404);
    const [{ job }, { results }] = await Promise.all([
      loadFacts(c.var.db, id),
      c.var.db
        .prepare(
          `SELECT m.id, m.kind, m.to_name, m.to_phone, m.text, m.opened_at, u.name AS by_name FROM client_message m JOIN app_user u ON u.id = m.opened_by
           WHERE m.job_id = ? AND m.business_id = :business ORDER BY m.opened_at DESC, m.rowid DESC`,
        )
        .bind(id)
        .all<{ id: string; kind: string; to_name: string; to_phone: string; text: string; opened_at: number; by_name: string }>(),
    ]);
    return c.json({
      suggested: suggestedMessage(job, today(c)),
      opened: results.map((m) => ({ id: m.id, label: messageKind(m.kind)?.label ?? m.kind, to: m.to_name, phone: m.to_phone, text: m.text, at: m.opened_at, by: m.by_name })),
    });
  });

  r.get("/:id/messages/new", async (c) => {
    const id = await jobIdOf(c.var.db, c.req.param("id"));
    if (!id) return c.json({ error: "not_found" }, 404);
    const facts = await loadFacts(c.var.db, id);
    // One of the two messages for a new Job is never right: who pays decides which.
    const wrong: MessageKey = facts.job.clientPays ? "received-partner" : "received-client";
    return c.json(await choices(c, facts, MESSAGE_KINDS.map((m) => m.key).filter((key) => key !== wrong), suggestedMessage(facts.job, today(c))));
  });

  r.post("/:id/messages", async (c) => {
    const id = await jobIdOf(c.var.db, c.req.param("id"));
    return id ? note(c, id, MESSAGE_KINDS.map((m) => m.key)) : c.json({ error: "not_found" }, 404);
  });

  return r;
}

/** For whoever goes on a Visit, from that Visit: only On the way and Job finished. */
export function myMessageRoutes() {
  const r = new Hono<AppContext>();
  const ownVisit = (c: Ctx) =>
    c.var.db.prepare("SELECT job_id, status FROM visit WHERE id = ? AND technician_id = ? AND business_id = :business").bind(c.req.param("id"), c.var.user.id).first<{ job_id: string; status: string }>();

  r.get("/visits/:id/messages/new", async (c) => {
    const visit = await ownVisit(c);
    if (!visit) return c.json({ error: "not_found" }, 404);
    const facts = await loadFacts(c.var.db, visit.job_id);
    // The one who is on the way is the one who writes, whatever day the Visit was planned for.
    facts.job.planned = [{ date: today(c), technician: c.var.user.name }];
    const suggested = ["Scheduled", "On my way"].includes(visit.status) ? "on-the-way" : visit.status === "Done" && suggestedMessage(facts.job, today(c)) === "finished" ? "finished" : null;
    return c.json(await choices(c, facts, TECHNICIANS_KINDS, suggested));
  });

  r.post("/visits/:id/messages", async (c) => {
    const visit = await ownVisit(c);
    return visit ? note(c, visit.job_id, TECHNICIANS_KINDS) : c.json({ error: "not_found" }, 404);
  });

  return r;
}
