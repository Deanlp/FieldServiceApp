import { Hono } from "hono";
import { CLAIM_DEADLINE_DAYS, claimReadiness, countdown, EXCHANGE_RETURN_DAYS, lastVisitDate, type ClaimJob, type Countdown } from "../domain/warranty-claim";
import type { AppContext } from "./app";
import { requireRole } from "./auth";
import type { BusinessDb } from "./business";
import { selectByIds } from "./by-ids";
import { isoDate, recordJobNote, text, type Ctx } from "./jobs";
import { capeTownDate } from "./my";

/**
 * Warranty Claim readiness: what SMEG pays on, tracked per Warranty Job, with
 * countdowns before money is lost and the "Check before adding" list. The rules
 * are the claim builder's own (src/domain/warranty-claim.ts).
 */

/** Amber this many days before the due date. */
const EXCHANGE_SOON_DAYS = 3;
const CLAIM_SOON_DAYS = 10;
/** "This week" on the Office overview. */
const WEEK_DAYS = 7;

export interface WarrantyState {
  jobId: string;
  jobNumber: number;
  status: string;
  customerName: string;
  partnerReference: string | null;
  sscClosedConfirmed: boolean;
  sparesReturned: boolean;
  exchange: boolean;
  unitReturned: boolean;
  extras: { amount: number; note: string | null };
  serialNumber: string | null;
  purchaseDate: string | null;
  /** The last finished Visit's date. */
  interventionDate: string | null;
  countdowns: { exchangeUnit: Countdown | null; claimDeadline: Countdown | null };
  /** Why it can't go on a claim yet; empty when it can. */
  notClaimableBecause: string[];
}

type Row = {
  id: string; number: number; status: string; customer_name: string; partner_reference: string | null; service_suburb: string;
  serial_number: string | null; purchase_date: string | null; ssc_closed_confirmed: number; spares_returned: number;
  exchange: number; unit_returned: number; extras_amount: number; extras_note: string | null;
};

const SELECT = `
  SELECT j.id, j.number, j.status, cu.name AS customer_name, j.partner_reference, j.service_suburb, j.serial_number, j.purchase_date,
    j.ssc_closed_confirmed, j.spares_returned, j.exchange, j.unit_returned, j.extras_amount, j.extras_note
  FROM job j JOIN contact cu ON cu.id = j.customer_id
  WHERE j.warranty = 1 AND j.business_id = :business`;

/** A Partner Reference may hold several SMEG tickets, e.g. "000010 / 000081". */
const ticketNumbers = (ref: string | null) => (ref ?? "").split(/[/,]/).map((t) => t.trim()).filter(Boolean);

async function statesFor(db: BusinessDb, rows: Row[], today: string): Promise<WarrantyState[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const [visits] = await selectByIds<[{ job_id: string; date: string; round_trip_km: number | null }[]]>(
    db,
    ids,
    "SELECT job_id, date, round_trip_km FROM visit WHERE status = 'Done' AND job_id IN (:ids) AND business_id = :business",
  );

  return rows.map((r) => {
    const claimJob: ClaimJob = {
      jobId: r.id,
      isWarranty: true,
      customerName: r.customer_name,
      ticketNumbers: ticketNumbers(r.partner_reference),
      repairDescription: "",
      town: r.service_suburb,
      visits: visits.filter((v) => v.job_id === r.id).map((v) => ({ date: v.date, roundTripKm: v.round_trip_km })),
      partsFitted: [],
      extras: { amount: r.extras_amount, note: r.extras_note ?? "" },
      serialNumber: r.serial_number,
      purchaseDate: r.purchase_date,
      sscClosedConfirmed: r.ssc_closed_confirmed === 1,
      sparesReturned: r.spares_returned === 1,
      exchange: r.exchange === 1,
      unitReturned: r.unit_returned === 1,
      alreadyClaimed: false,
      carriedForward: false,
    };
    const intervention = lastVisitDate(claimJob);
    const open = r.status !== "Closed" && r.status !== "Cancelled";
    return {
      jobId: r.id,
      jobNumber: r.number,
      status: r.status,
      customerName: r.customer_name,
      partnerReference: r.partner_reference,
      sscClosedConfirmed: claimJob.sscClosedConfirmed,
      sparesReturned: claimJob.sparesReturned,
      exchange: claimJob.exchange,
      unitReturned: claimJob.unitReturned,
      extras: { amount: r.extras_amount, note: r.extras_note },
      serialNumber: r.serial_number,
      purchaseDate: r.purchase_date,
      interventionDate: intervention,
      countdowns: {
        exchangeUnit:
          intervention && open && claimJob.exchange && !claimJob.unitReturned ? countdown(intervention, EXCHANGE_RETURN_DAYS, EXCHANGE_SOON_DAYS, today) : null,
        claimDeadline: intervention && open && r.status !== "Claimed" ? countdown(intervention, CLAIM_DEADLINE_DAYS, CLAIM_SOON_DAYS, today) : null,
      },
      notClaimableBecause: claimReadiness(claimJob, today),
    };
  });
}

async function stateOf(db: BusinessDb, jobId: string, today: string) {
  const row = await db.prepare(`${SELECT} AND j.id = ?`).bind(jobId).first<Row>();
  return row ? (await statesFor(db, [row], today))[0]! : null;
}

class Invalid extends Error {}

function flag(v: unknown, code: string): boolean | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== "boolean") throw new Invalid(code);
  return v;
}

/** GET and PATCH /jobs/:id/warranty: the readiness details of one Warranty Job. */
export function jobWarrantyRoutes() {
  const r = new Hono<AppContext>();
  r.use(requireRole("office"));
  r.onError((err, c) => (err instanceof Invalid ? c.json({ error: err.message }, 400) : Promise.reject(err)));

  const today = (c: Ctx) => capeTownDate(c.var.deps.clock.now());
  const notWarranty = async (db: BusinessDb, id: string) => {
    const job = await db.prepare("SELECT warranty FROM job WHERE id = ? AND business_id = :business").bind(id).first<{ warranty: number }>();
    return !job ? "not_found" : job.warranty !== 1 ? "not_a_warranty_job" : null;
  };

  r.get("/:id/warranty", async (c) => {
    const problem = await notWarranty(c.var.db, c.req.param("id"));
    if (problem) return c.json({ error: problem }, problem === "not_found" ? 404 : 400);
    return c.json(await stateOf(c.var.db, c.req.param("id"), today(c)));
  });

  r.patch("/:id/warranty", async (c) => {
    const db = c.var.db;
    const id = c.req.param("id");
    const problem = await notWarranty(db, id);
    if (problem) return c.json({ error: problem }, problem === "not_found" ? 404 : 400);
    const before = (await stateOf(db, id, today(c)))!;
    if (before.status === "Closed" || before.status === "Cancelled") return c.json({ error: "job_not_open" }, 400);

    const b = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    const ssc = flag(b.sscClosedConfirmed, "invalid_flag");
    const spares = flag(b.sparesReturned, "invalid_flag");
    const exchange = flag(b.exchange, "invalid_flag");
    let unitReturned = flag(b.unitReturned, "invalid_flag");
    const nextExchange = exchange ?? before.exchange;
    if (!nextExchange) unitReturned = false; // no exchange unit, nothing to return

    let extrasAmount: number | undefined;
    if (b.extrasAmount !== undefined) {
      const n = b.extrasAmount;
      if (typeof n !== "number" || !Number.isFinite(n) || n < 0 || n > 100_000) throw new Invalid("invalid_extras_amount");
      extrasAmount = Math.round(n * 100) / 100;
    }
    let extrasNote: string | null | undefined;
    if (b.extrasNote !== undefined) {
      extrasNote = text(b.extrasNote);
      if (extrasNote && extrasNote.length > 500) throw new Invalid("extras_note_too_long");
    }
    let serial: string | null | undefined;
    if (b.serialNumber !== undefined) {
      serial = text(b.serialNumber)?.toUpperCase() ?? null; // saved in capitals so the same serial always matches
      if (serial && serial.length > 60) throw new Invalid("invalid_serial_number");
    }
    let purchaseDate: string | null | undefined;
    if (b.purchaseDate !== undefined) {
      try {
        purchaseDate = isoDate(b.purchaseDate);
      } catch {
        throw new Invalid("invalid_purchase_date");
      }
    }
    // A Job already ready to claim must keep what got it there.
    if (before.status === "Ready to claim" && (serial === null || purchaseDate === null)) throw new Invalid("serial_and_purchase_date_required");

    const sets: [string, unknown][] = [];
    const notes: string[] = [];
    const tick = (column: string, label: string, value: boolean | undefined, was: boolean) => {
      if (value === undefined || value === was) return;
      sets.push([column, value ? 1 : 0]);
      notes.push(`${label}: ${value ? "yes" : "no"}`);
    };
    tick("ssc_closed_confirmed", "SSC closed confirmed", ssc, before.sscClosedConfirmed);
    tick("spares_returned", "Spares returned", spares, before.sparesReturned);
    tick("exchange", "Exchange unit", exchange, before.exchange);
    tick("unit_returned", "Unit returned", unitReturned, before.unitReturned);
    if (extrasAmount !== undefined && extrasAmount !== before.extras.amount) {
      sets.push(["extras_amount", extrasAmount]);
      notes.push(`Extras: R${extrasAmount.toFixed(2)}`);
    }
    if (extrasNote !== undefined && extrasNote !== before.extras.note) {
      sets.push(["extras_note", extrasNote]);
      notes.push("Extras note changed");
    }
    if (serial !== undefined && serial !== before.serialNumber) {
      sets.push(["serial_number", serial]);
      notes.push(`Serial number: ${serial ?? "removed"}`);
    }
    if (purchaseDate !== undefined && purchaseDate !== before.purchaseDate) {
      sets.push(["purchase_date", purchaseDate]);
      notes.push(`Purchase date: ${purchaseDate ?? "removed"}`);
    }

    if (sets.length > 0) {
      await db
        .prepare(`UPDATE job SET ${sets.map(([col]) => `${col} = ?`).join(", ")} WHERE id = ? AND business_id = :business`)
        .bind(...sets.map(([, v]) => v), id)
        .run();
      await recordJobNote(c as unknown as Ctx, id, "warranty", notes.join("; "));
    }
    return c.json(await stateOf(db, id, today(c)));
  });

  return r;
}

/** GET /warranty: the Office overview: counts, the "Check before adding" list and the deadlines coming up. */
export function warrantyRoutes() {
  const r = new Hono<AppContext>();
  r.use(requireRole("office"));

  r.get("/", async (c) => {
    const db = c.var.db;
    const today = capeTownDate(c.var.deps.clock.now());
    const { results } = await db.prepare(`${SELECT} AND j.status NOT IN ('Closed', 'Cancelled') ORDER BY j.number`).all<Row>();
    const states = await statesFor(db, results, today);

    const ready = states.filter((s) => s.status === "Ready to claim");
    const soonest = (s: WarrantyState) =>
      Math.min(...[s.countdowns.exchangeUnit, s.countdowns.claimDeadline].filter((x): x is Countdown => x !== null).map((x) => x.daysLeft));
    const withDeadline = states.filter((s) => s.countdowns.exchangeUnit || s.countdowns.claimDeadline);
    const deadlines = withDeadline.filter((s) => soonest(s) <= WEEK_DAYS || s.countdowns.exchangeUnit?.level === "soon" || s.countdowns.claimDeadline?.level === "soon");
    deadlines.sort((a, b) => soonest(a) - soonest(b) || a.jobNumber - b.jobNumber);

    return c.json({
      counts: {
        readyToClaim: ready.filter((s) => s.notClaimableBecause.length === 0).length,
        blocked: ready.filter((s) => s.notClaimableBecause.length > 0).length,
        deadlinesThisWeek: withDeadline.filter((s) => soonest(s) >= 0 && soonest(s) <= WEEK_DAYS).length,
        overdue: withDeadline.filter((s) => soonest(s) < 0).length,
      },
      checkBeforeAdding: ready.filter((s) => s.notClaimableBecause.length > 0),
      deadlines,
    });
  });

  return r;
}
