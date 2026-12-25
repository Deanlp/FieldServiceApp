import { Hono } from "hono";
import type { AppContext } from "./app";
import { requireRole } from "./auth";
import type { BusinessDb } from "./business";
import { capeTownDate } from "./my";

const NOT_RECORDED = "(not recorded)";
const DAY = 86_400_000;

interface Count {
  label: string;
  jobs: number;
}

export interface Stats {
  range: { from: string; to: string };
  model: string | null;
  totals: { jobs: number; cancelled: number };
  applianceTypes: Count[];
  brands: Count[];
  models: { brand: string; model: string; jobs: number }[];
  faultCategories: Count[];
  uncategorised: number;
  leadChannels: (Count & { cancelled: number })[];
  partners: { partnerId: string; label: string; jobs: number; cancelled: number }[];
  warrantyByMonth: { month: string; warranty: number; private: number }[];
}

class Invalid extends Error {}

function validDate(v: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Invalid("invalid_date");
  const d = new Date(`${v}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) throw new Invalid("invalid_date");
  return v;
}

/** Three calendar months before `iso`, clamped to the end of a shorter month. */
function threeMonthsBefore(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  const target = new Date(Date.UTC(y, m - 1 - 3, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, lastDay));
  return target.toISOString().slice(0, 10);
}

function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  let [y, m] = from.split("-").map(Number) as [number, number];
  const [ty, tm] = to.split("-").map(Number) as [number, number];
  while (y < ty || (y === ty && m <= tm)) {
    out.push(`${y}-${String(m).padStart(2, "0")}`);
    if (++m > 12) {
      m = 1;
      y++;
    }
  }
  return out;
}

async function compute(db: BusinessDb, from: string, to: string, model: string | null): Promise<Stats> {
  // Cape Town is UTC+2 all year, so a local day runs from 00:00+02:00.
  const startMs = Date.parse(`${from}T00:00:00+02:00`);
  const endMs = Date.parse(`${to}T00:00:00+02:00`) + DAY;
  const inRange = "j.business_id = :business AND j.created_at >= ?1 AND j.created_at < ?2";
  const repaired = `${inRange} AND j.outcome IS NOT 'Cancelled'`;

  const [totals, types, brands, models, faults, uncategorised, channels, partners, months] = await db.batch([
    db.prepare(`SELECT COUNT(*) AS jobs, COALESCE(SUM(j.outcome IS 'Cancelled'), 0) AS cancelled FROM job j WHERE ${inRange}`).bind(startMs, endMs),
    db.prepare(`SELECT j.appliance_type AS label, COUNT(*) AS jobs FROM job j WHERE ${repaired} GROUP BY j.appliance_type ORDER BY jobs DESC, label COLLATE NOCASE`).bind(startMs, endMs),
    db.prepare(`SELECT COALESCE(j.brand, '${NOT_RECORDED}') AS label, COUNT(*) AS jobs FROM job j WHERE ${repaired} GROUP BY label ORDER BY jobs DESC, label COLLATE NOCASE`).bind(startMs, endMs),
    db
      .prepare(
        `SELECT COALESCE(j.brand, '${NOT_RECORDED}') AS brand, j.model AS model, COUNT(*) AS jobs FROM job j
         WHERE ${repaired} AND j.model IS NOT NULL GROUP BY j.brand, j.model ORDER BY jobs DESC, model LIMIT 20`,
      )
      .bind(startMs, endMs),
    db
      .prepare(
        `SELECT j.fault_category AS label, COUNT(*) AS jobs FROM job j
         WHERE ${repaired} AND j.fault_category IS NOT NULL AND (?3 IS NULL OR j.model = ?3) GROUP BY label ORDER BY jobs DESC, label COLLATE NOCASE`,
      )
      .bind(startMs, endMs, model),
    db
      .prepare(`SELECT COUNT(*) AS n FROM job j WHERE ${repaired} AND j.fault_category IS NULL AND (?3 IS NULL OR j.model = ?3)`)
      .bind(startMs, endMs, model),
    db
      .prepare(
        `SELECT COALESCE(j.lead_channel, 'Not recorded') AS label, COUNT(*) AS jobs, COALESCE(SUM(j.outcome IS 'Cancelled'), 0) AS cancelled FROM job j
         WHERE ${inRange} GROUP BY label ORDER BY jobs DESC, label COLLATE NOCASE`,
      )
      .bind(startMs, endMs),
    db
      .prepare(
        `SELECT j.partner_id AS partnerId, c.name AS label, COUNT(*) AS jobs, COALESCE(SUM(j.outcome IS 'Cancelled'), 0) AS cancelled
         FROM job j JOIN partner c ON c.id = j.partner_id WHERE ${inRange} GROUP BY j.partner_id ORDER BY jobs DESC, label COLLATE NOCASE`,
      )
      .bind(startMs, endMs),
    db
      .prepare(
        `SELECT strftime('%Y-%m', j.created_at / 1000 + 7200, 'unixepoch') AS month, j.warranty AS warranty, COUNT(*) AS jobs
         FROM job j WHERE ${repaired} GROUP BY month, j.warranty`,
      )
      .bind(startMs, endMs),
  ]);

  const byMonth = new Map<string, { warranty: number; private: number }>();
  for (const r of months!.results as { month: string; warranty: number; jobs: number }[]) {
    const m = byMonth.get(r.month) ?? { warranty: 0, private: 0 };
    m[r.warranty === 1 ? "warranty" : "private"] += r.jobs;
    byMonth.set(r.month, m);
  }
  const t = totals!.results[0] as { jobs: number; cancelled: number };
  return {
    range: { from, to },
    model,
    totals: { jobs: t.jobs, cancelled: t.cancelled },
    applianceTypes: types!.results as unknown as Count[],
    brands: brands!.results as unknown as Count[],
    models: models!.results as unknown as Stats["models"],
    faultCategories: faults!.results as unknown as Count[],
    uncategorised: (uncategorised!.results[0] as { n: number }).n,
    leadChannels: channels!.results as unknown as Stats["leadChannels"],
    partners: partners!.results as unknown as Stats["partners"],
    warrantyByMonth: monthsBetween(from.slice(0, 7), to.slice(0, 7)).map((month) => ({ month, ...(byMonth.get(month) ?? { warranty: 0, private: 0 }) })),
  };
}

/** A CSV cell: numbers as-is; text quoted when needed, and neutralised if a spreadsheet would read it as a formula. */
function cell(v: string | number): string {
  if (typeof v === "number") return String(v);
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}
const csv = (header: string[], rows: (string | number)[][]) => [header, ...rows].map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";

const REPORTS: Record<string, (s: Stats) => string> = {
  "appliance-types": (s) => csv(["Appliance type", "Jobs"], s.applianceTypes.map((r) => [r.label, r.jobs])),
  brands: (s) => csv(["Brand", "Jobs"], s.brands.map((r) => [r.label, r.jobs])),
  models: (s) => csv(["Brand", "Model", "Jobs"], s.models.map((r) => [r.brand, r.model, r.jobs])),
  faults: (s) => csv(["Fault category", "Jobs"], s.faultCategories.map((r) => [r.label, r.jobs])),
  "lead-channels": (s) => csv(["Lead channel", "Jobs", "Cancelled"], s.leadChannels.map((r) => [r.label, r.jobs, r.cancelled])),
  partners: (s) => csv(["Partner", "Jobs", "Cancelled"], s.partners.map((r) => [r.label, r.jobs, r.cancelled])),
  "warranty-by-month": (s) => csv(["Month", "Warranty Jobs", "Private Jobs"], s.warrantyByMonth.map((r) => [r.month, r.warranty, r.private])),
};

export function statsRoutes() {
  const r = new Hono<AppContext>();
  r.use(requireRole("office"));
  r.onError((err, c) => (err instanceof Invalid ? c.json({ error: err.message }, 400) : Promise.reject(err)));

  const parse = (c: import("hono").Context<AppContext>) => {
    const today = capeTownDate(c.var.deps.clock.now());
    const to = validDate(c.req.query("to") ?? today);
    const from = validDate(c.req.query("from") ?? threeMonthsBefore(to));
    if (from > to) throw new Invalid("invalid_range");
    const rawModel = (c.req.query("model") ?? "").trim().toUpperCase();
    return { from, to, model: rawModel || null };
  };

  r.get("/", async (c) => {
    const { from, to, model } = parse(c);
    return c.json(await compute(c.var.db, from, to, model));
  });

  r.get("/csv/:report", async (c) => {
    const build = REPORTS[c.req.param("report")];
    if (!build) return c.json({ error: "not_found" }, 404);
    const { from, to, model } = parse(c);
    const body = build(await compute(c.var.db, from, to, model));
    const suffix = model && c.req.param("report") === "faults" ? `_${model.replace(/[^A-Z0-9]+/g, "-")}` : "";
    return new Response(body, {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="${c.req.param("report")}_${from}_to_${to}${suffix}.csv"`,
        "cache-control": "private, no-store",
      },
    });
  });

  return r;
}
