import { Hono } from "hono";
import { normaliseSaPhone } from "../domain/phone";
import type { AppContext } from "./app";
import { normaliseEmail, requireOwner, toUser, type Role, type User, type UserRow } from "./auth";
import type { BusinessDb } from "./business";

/** A person as the owner sees them on the Users screen. */
export interface ListedUser extends User {
  phone: string | null;
  lastSignInAt: number | null;
}

/** The three choices on screen. An owner is an Office user with the owner flag. */
const ROLES = { owner: ["office", 1], office: ["office", 0], technician: ["technician", 0] } as const satisfies Record<string, readonly [Role, number]>;
type RoleChoice = keyof typeof ROLES;

type Row = UserRow & { phone: string | null; last_sign_in_at: number | null };
const toListed = (r: Row): ListedUser => ({ ...toUser(r), phone: r.phone, lastSignInAt: r.last_sign_in_at });

class Invalid extends Error {}
const fail = (code: string): never => {
  throw new Invalid(code);
};

const nameOf = (v: unknown) => (typeof v === "string" ? v.trim().replace(/\s+/g, " ") : "") || fail("name_required");
function emailOf(v: unknown) {
  const email = normaliseEmail(v);
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) ? email : fail("invalid_email");
}
const phoneOf = (v: unknown) => (typeof v !== "string" || !v.trim() ? null : (normaliseSaPhone(v) ?? fail("invalid_phone")));
const roleOf = (v: unknown): readonly [Role, number] => (typeof v === "string" && Object.hasOwn(ROLES, v) ? ROLES[v as RoleChoice] : fail("role_required"));

const load = (db: BusinessDb, id: string) => db.prepare("SELECT * FROM app_user WHERE id = ? AND is_system = 0 AND business_id = :business").bind(id).first<Row>();

/** Signs someone out everywhere, and makes a code that is on its way worthless. */
const endSignIns = (db: BusinessDb, id: string) =>
  ["user_session", "sign_in_code"].map((table) => db.prepare(`DELETE FROM ${table} WHERE user_id IN (SELECT id FROM app_user WHERE id = ? AND business_id = :business)`).bind(id));

/** Owner-only: who can sign in, and as what. Nobody is ever deleted, so old visits and notes keep their name. */
export function userRoutes() {
  const r = new Hono<AppContext>();
  r.use(requireOwner);
  r.onError((err, c) => (err instanceof Invalid ? c.json({ error: err.message }, 400) : Promise.reject(err)));

  // The email address is the login, so it has to be new to the whole app and not only to this business.
  const emailTaken = async (all: D1Database, email: string, selfId = "") => (await all.prepare("SELECT 1 FROM app_user WHERE email = ? AND id != ?").bind(email, selfId).first()) !== null;

  r.get("/", async (c) => {
    const { results } = await c.var.db.prepare("SELECT * FROM app_user WHERE business_id = :business AND is_system = 0 ORDER BY active DESC, created_at, email").all<Row>();
    return c.json(results.map(toListed));
  });

  r.post("/", async (c) => {
    const b = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    const [name, email, phone, [role, isOwner]] = [nameOf(b.name), emailOf(b.email), phoneOf(b.phone), roleOf(b.role)];
    if (await emailTaken(c.env.DB, email)) return c.json({ error: "email_taken" }, 409);
    const id = crypto.randomUUID();
    await c.var.db
      .prepare("INSERT INTO app_user (id, business_id, name, email, phone, role, is_owner, active, created_at) VALUES (?, :business, ?, ?, ?, ?, ?, 1, ?)")
      .bind(id, name, email, phone, role, isOwner, c.var.deps.clock.now())
      .run();
    return c.json(toListed((await load(c.var.db, id))!), 201);
  });

  /** Changes what is sent: name, email, phone, role, or whether the login is on. */
  r.patch("/:id", async (c) => {
    const db = c.var.db;
    const id = c.req.param("id");
    const was = await load(db, id);
    if (!was) return c.json({ error: "not_found" }, 404);
    const b = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    const name = b.name === undefined ? was.name : nameOf(b.name);
    const email = b.email === undefined ? was.email : emailOf(b.email);
    const phone = b.phone === undefined ? was.phone : phoneOf(b.phone);
    const [role, isOwner] = b.role === undefined ? ([was.role, was.is_owner] as const) : roleOf(b.role);
    const active = typeof b.active === "boolean" ? Number(b.active) : was.active;
    const roleChanged = role !== was.role || isOwner !== was.is_owner;
    const self = id === c.var.user.id;
    if (self && (roleChanged || !active)) return c.json({ error: "cannot_change_self" }, 400);
    if (email !== was.email && (await emailTaken(c.env.DB, email, id))) return c.json({ error: "email_taken" }, 409);

    // The database checks that an owner is left, so two owners who remove each other at the same time can't both succeed.
    const update = db
      .prepare(
        `UPDATE app_user SET name = ?1, email = ?2, phone = ?3, role = ?4, is_owner = ?5, active = ?6
         WHERE id = ?7 AND business_id = :business
           AND ((?5 = 1 AND ?6 = 1) OR EXISTS (SELECT 1 FROM app_user o WHERE o.business_id = :business AND o.id != ?7 AND o.is_owner = 1 AND o.active = 1))`,
      )
      .bind(name, email, phone, role, isOwner, active, id);
    // Whoever changes their own email stays signed in, so that a typing mistake can still be put right.
    const signOut = !self && (!active || roleChanged || email !== was.email);
    const [saved] = await db.batch([update, ...(signOut ? endSignIns(db, id) : [])]);
    if ((saved?.meta.changes ?? 0) === 0) return c.json({ error: "last_owner" }, 409);
    return c.json(toListed((await load(db, id))!));
  });

  /** For a lost phone. The login itself stays on. */
  r.post("/:id/sign-out", async (c) => {
    const id = c.req.param("id");
    if (!(await load(c.var.db, id))) return c.json({ error: "not_found" }, 404);
    await c.var.db.batch(endSignIns(c.var.db, id));
    return c.json({ ok: true });
  });

  return r;
}
