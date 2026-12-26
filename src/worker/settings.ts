import { Hono } from "hono";
import { goesTo, MESSAGE_KINDS, messageKind, parseRand, rand, wordingProblem, type MessageKey } from "../domain/message-wording";
import type { AppContext } from "./app";
import { requireOwner, requireRole } from "./auth";
import type { BusinessDb } from "./business";

/** A Partner as the settings hold it. Only the two rules decide what happens, never the name. */
export interface Partner {
  id: string;
  name: string;
  active: boolean;
  showsReleaseForm: boolean;
  joinsSmegClaim: boolean;
}

export interface Settings {
  /** How the business signs its messages. */
  messageName: string;
  /** As it reads in a message, such as "R700". Null until the owner fills it in. */
  fee: string | null;
  /** How long the workmanship is covered, such as "3 months". Null until the owner fills it in. */
  coverPeriod: string | null;
  wording: Record<MessageKey, string>;
}

const FEE = "assessment_fee_cents";
const COVER = "cover_period";
const WORDING = "wording:";

type PartnerRow = { id: string; name: string; active: number; shows_release_form: number; joins_smeg_claim: number };
const toPartner = (p: PartnerRow): Partner => ({
  id: p.id, name: p.name, active: p.active === 1, showsReleaseForm: p.shows_release_form === 1, joinsSmegClaim: p.joins_smeg_claim === 1,
});

export async function loadPartners(db: BusinessDb): Promise<Partner[]> {
  const { results } = await db.prepare("SELECT * FROM partner WHERE business_id = :business ORDER BY position, name").all<PartnerRow>();
  return results.map(toPartner);
}

/** The settings as they are now. Read them each time a message is written, so that a change shows in the next one. */
export async function loadSettings(db: BusinessDb): Promise<Settings> {
  const [business, { results }] = await Promise.all([
    db.prepare("SELECT message_name FROM business WHERE id = :business").first<{ message_name: string }>(),
    db.prepare("SELECT key, value FROM app_setting WHERE business_id = :business").all<{ key: string; value: string }>(),
  ]);
  const saved = new Map(results.map((s) => [s.key, s.value]));
  const fee = saved.get(FEE);
  return {
    messageName: business?.message_name ?? "",
    fee: fee ? rand(Number(fee)) : null,
    coverPeriod: saved.get(COVER) ?? null,
    wording: Object.fromEntries(MESSAGE_KINDS.map((m) => [m.key, saved.get(WORDING + m.key) ?? m.text])) as Settings["wording"],
  };
}

const save = (db: BusinessDb, key: string, value: string | null) =>
  value === null
    ? db.prepare("DELETE FROM app_setting WHERE key = ? AND business_id = :business").bind(key)
    : db.prepare("INSERT INTO app_setting (business_id, key, value) VALUES (:business, ?, ?) ON CONFLICT (business_id, key) DO UPDATE SET value = excluded.value").bind(key, value);

const words = (v: unknown) => (typeof v === "string" ? v.trim().replace(/\s+/g, " ") : "");

/** The dropdown on a new Job: the Partners that are switched on. */
export function partnerRoutes() {
  const r = new Hono<AppContext>();
  r.use(requireRole("office"));
  r.get("/", async (c) => c.json((await loadPartners(c.var.db)).filter((p) => p.active)));
  return r;
}

/** Everything the owner can change without a developer. Nobody else can open or change it. */
export function settingsRoutes() {
  const r = new Hono<AppContext>();
  r.use(requireOwner);

  const view = async (db: BusinessDb) => {
    const [{ wording, ...rest }, partners] = await Promise.all([loadSettings(db), loadPartners(db)]);
    return {
      ...rest,
      partners,
      messages: MESSAGE_KINDS.map((m) => ({ key: m.key, label: m.label, to: goesTo(m), fields: ["name", ...m.fields], text: wording[m.key], original: m.text })),
    };
  };

  r.get("/", async (c) => c.json(await view(c.var.db)));

  /** Only what is sent changes. An empty fee or cover period clears it. */
  r.patch("/", async (c) => {
    const db = c.var.db;
    const b = ((await c.req.json().catch(() => null)) ?? {}) as { messageName?: unknown; fee?: unknown; coverPeriod?: unknown };
    const writes: D1PreparedStatement[] = [];
    if (b.messageName !== undefined) {
      const name = words(b.messageName);
      if (!name || name.length > 60) return c.json({ error: "message_name_required" }, 400);
      writes.push(db.prepare("UPDATE business SET message_name = ? WHERE id = :business").bind(name));
    }
    if (b.fee !== undefined) {
      const typed = words(b.fee);
      const cents = typed ? parseRand(typed) : null;
      if (typed && cents === null) return c.json({ error: "invalid_fee" }, 400);
      writes.push(save(db, FEE, cents === null ? null : String(cents)));
    }
    if (b.coverPeriod !== undefined) {
      const period = words(b.coverPeriod);
      if (period.length > 60 || /[[\]]/.test(period)) return c.json({ error: "invalid_cover_period" }, 400);
      writes.push(save(db, COVER, period || null));
    }
    if (writes.length > 0) await db.batch(writes);
    return c.json(await view(db));
  });

  /** `text: null` goes back to the original wording. */
  r.put("/messages/:key", async (c) => {
    const kind = messageKind(c.req.param("key"));
    if (!kind) return c.json({ error: "not_found" }, 404);
    const { text } = ((await c.req.json().catch(() => null)) ?? {}) as { text?: unknown };
    const wording = text === null ? null : typeof text === "string" ? text.replace(/\r\n/g, "\n").trim() : "";
    const problem = wording === null ? null : wordingProblem(kind, wording);
    if (problem) return c.json(problem, 400);
    await save(c.var.db, WORDING + kind.key, wording === kind.text ? null : wording).run();
    return c.json(await view(c.var.db));
  });

  const nameTaken = (db: BusinessDb, name: string, selfId = "") =>
    db.prepare("SELECT 1 FROM partner WHERE name = ? AND id != ? AND business_id = :business").bind(name, selfId).first();

  r.post("/partners", async (c) => {
    const db = c.var.db;
    const b = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    const name = words(b.name);
    if (!name || name.length > 60) return c.json({ error: "partner_name_required" }, 400);
    if (await nameTaken(db, name)) return c.json({ error: "partner_name_taken" }, 409);
    await db
      .prepare(
        `INSERT INTO partner (id, business_id, name, shows_release_form, joins_smeg_claim, position)
         VALUES (?, :business, ?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM partner WHERE business_id = :business))`,
      )
      .bind(crypto.randomUUID(), name, b.showsReleaseForm === true ? 1 : 0, b.joinsSmegClaim === true ? 1 : 0)
      .run();
    return c.json(await view(db), 201);
  });

  /** Renames a Partner, switches it on or off, or changes its rules. Jobs that have it keep it. */
  r.patch("/partners/:id", async (c) => {
    const db = c.var.db;
    const id = c.req.param("id");
    const row = await db.prepare("SELECT * FROM partner WHERE id = ? AND business_id = :business").bind(id).first<PartnerRow>();
    if (!row) return c.json({ error: "not_found" }, 404);
    const b = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    const name = b.name === undefined ? row.name : words(b.name);
    if (!name || name.length > 60) return c.json({ error: "partner_name_required" }, 400);
    if (await nameTaken(db, name, id)) return c.json({ error: "partner_name_taken" }, 409);
    const flag = (sent: unknown, now: number) => (typeof sent === "boolean" ? Number(sent) : now);
    await db
      .prepare("UPDATE partner SET name = ?, active = ?, shows_release_form = ?, joins_smeg_claim = ? WHERE id = ? AND business_id = :business")
      .bind(name, flag(b.active, row.active), flag(b.showsReleaseForm, row.shows_release_form), flag(b.joinsSmegClaim, row.joins_smeg_claim), id)
      .run();
    return c.json(await view(db));
  });

  return r;
}
