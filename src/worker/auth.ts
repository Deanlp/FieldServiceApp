import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import { APP_NAME } from "../domain/app-name";
import type { AppContext, Deps } from "./app";
import { afterResponse } from "./background";
import { businessDb, FIRST_BUSINESS } from "./business";
import { constantTimeEqual, randomToken, sha256Hex, sixDigitCode } from "./crypto";
import { countTry, isLimited, MAX_TRIES_PER_HOUR, networkOf } from "./sign-in-limit";

export type Role = "office" | "technician";

export interface User {
  id: string;
  name: string;
  email: string;
  role: Role;
  isOwner: boolean;
  active: boolean;
}

const MINUTE = 60_000;
const DAY = 86_400_000;
const CODE_LIFETIME = 10 * MINUTE;
const MAX_CODES_PER_HOUR = 5;
const MAX_FAILED_ATTEMPTS = 5;
const SESSION_LIFETIME: Record<Role, number> = { technician: 90 * DAY, office: 14 * DAY };
const COOKIE = "hh_session";
/** A setup key has to be long enough that nobody can guess it. */
const MIN_SETUP_KEY = 20;

export type UserRow = { id: string; business_id: string; name: string; email: string; role: Role; is_owner: number; active: number };

export const toUser = (r: UserRow): User => ({
  id: r.id,
  name: r.name,
  email: r.email,
  role: r.role,
  isOwner: r.is_owner === 1,
  active: r.active === 1,
});

export const normaliseEmail = (email: unknown) => (typeof email === "string" ? email.trim().toLowerCase() : "");

export async function findUserByEmail(db: D1Database, email: string): Promise<UserRow | null> {
  return db.prepare("SELECT * FROM app_user WHERE email = ?").bind(email).first<UserRow>();
}

/** Emails a new sign-in code if the address belongs to an active user who hasn't had too many this hour. */
async function sendCode(db: D1Database, deps: Deps, email: string, now: number) {
  const user = email ? await findUserByEmail(db, email) : null;
  if (!user || user.active !== 1) return;
  const recent = await db.prepare("SELECT COUNT(*) AS n FROM sign_in_code WHERE user_id = ? AND created_at > ?")
    .bind(user.id, now - 60 * MINUTE)
    .first<{ n: number }>();
  if ((recent?.n ?? 0) >= MAX_CODES_PER_HOUR) return;
  const code = sixDigitCode();
  await db.prepare("INSERT INTO sign_in_code (id, user_id, code_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?)")
    .bind(crypto.randomUUID(), user.id, await sha256Hex(`${user.id}:${code}`), now, now + CODE_LIFETIME)
    .run();
  await deps.mailer.send({
    to: [user.email],
    subject: `Your ${APP_NAME} sign-in code: ${code}`,
    text: `Your sign-in code is ${code}. It expires in 10 minutes. If you didn't ask for it, ignore this email.`,
  });
}

/**
 * The first login can be made until somebody has signed in: until then, the email address may
 * have been typed wrong, or the mail not work yet. Answers who it was made for, if anyone.
 */
async function firstLogin(db: D1Database): Promise<{ open: boolean; id?: string }> {
  const { results } = await db.prepare("SELECT id, last_sign_in_at FROM app_user WHERE is_system = 0 LIMIT 2").all<{ id: string; last_sign_in_at: number | null }>();
  return { open: results.length === 0 || (results.length === 1 && results[0]!.last_sign_in_at === null), id: results[0]?.id };
}

/** Routes that work without a session: setup, request a code, verify it, sign out. */
export function authRoutes() {
  const r = new Hono<AppContext>();

  /** Whether the sign-in page should offer to make the first login. */
  r.get("/setup", async (c) => c.json({ open: (await firstLogin(c.env.DB)).open }));

  r.post("/setup", async (c) => {
    const now = c.var.deps.clock.now();
    const network = networkOf(c.req.header("cf-connecting-ip"));
    if (await isLimited(c.env.DB, network, now)) return c.json({ error: "too_many_tries" }, 429);
    const token = c.req.header("x-setup-token");
    if (!c.env.SETUP_TOKEN || !token || !constantTimeEqual(token, c.env.SETUP_TOKEN)) {
      await countTry(c.env.DB, network, now);
      return c.json({ error: "forbidden" }, 403);
    }
    if (c.env.SETUP_TOKEN.length < MIN_SETUP_KEY) return c.json({ error: "setup_key_too_short" }, 403);
    const first = await firstLogin(c.env.DB);
    if (!first.open) return c.json({ error: "already_set_up" }, 409);

    const body = await c.req.json<{ name?: string; email?: string }>().catch(() => ({}) as { name?: string; email?: string });
    const email = normaliseEmail(body.email);
    const name = (body.name ?? "").trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !name) return c.json({ error: "name_and_email_required" }, 400);

    const id = first.id ?? crypto.randomUUID();
    await c.env.DB.batch(
      first.id
        ? [
            c.env.DB.prepare("UPDATE app_user SET name = ?, email = ? WHERE id = ?").bind(name, email, id),
            c.env.DB.prepare("DELETE FROM sign_in_code WHERE user_id = ?").bind(id),
          ]
        : [
            c.env.DB.prepare("INSERT INTO app_user (id, business_id, name, email, role, is_owner, active, created_at) VALUES (?, ?, ?, ?, 'office', 1, 1, ?)").bind(id, FIRST_BUSINESS, name, email, now),
          ],
    );
    // Sent now and not afterwards, so that the owner hears it straight away when the mail doesn't work.
    if (!c.var.deps.mailer.ready) return c.json({ id, code: "email_not_set_up" }, 201);
    const code = await sendCode(c.env.DB, c.var.deps, email, now).then(
      () => "sent",
      (err) => {
        console.error("Couldn't send the first sign-in code", err);
        return "refused";
      },
    );
    return c.json({ id, code }, 201);
  });

  r.post("/auth/request-code", async (c) => {
    const { email: raw } = await c.req.json<{ email?: string }>().catch(() => ({}) as { email?: string });
    const now = c.var.deps.clock.now();
    if ((await countTry(c.env.DB, networkOf(c.req.header("cf-connecting-ip")), now)) > MAX_TRIES_PER_HOUR) {
      return c.json({ error: "too_many_tries" }, 429);
    }
    if (!c.var.deps.mailer.ready) return c.json({ error: "email_not_set_up" }, 503); // the same for everyone, so it says nothing about who has a login
    // Answer first, the same way for every address, and look it up afterwards.
    await afterResponse(c, () => sendCode(c.env.DB, c.var.deps, normaliseEmail(raw), now));
    return c.json({ ok: true });
  });

  r.post("/auth/verify", async (c) => {
    const body = await c.req.json<{ email?: string; code?: string }>().catch(() => ({}) as { email?: string; code?: string });
    const email = normaliseEmail(body.email);
    const code = typeof body.code === "string" ? body.code.trim() : "";
    const now = c.var.deps.clock.now();
    const network = networkOf(c.req.header("cf-connecting-ip"));
    if (await isLimited(c.env.DB, network, now)) return c.json({ error: "too_many_tries" }, 429);

    // Every address takes the same steps, so the time taken says nothing about who has a login.
    const user = await c.env.DB.prepare(
      `SELECT u.*, k.id AS code_id, k.code_hash, k.expires_at, k.used_at, k.failed_attempts
       FROM app_user u LEFT JOIN sign_in_code k
         ON k.id = (SELECT id FROM sign_in_code WHERE user_id = u.id ORDER BY created_at DESC, rowid DESC LIMIT 1)
       WHERE u.email = ? AND u.active = 1`,
    )
      .bind(email)
      .first<UserRow & { code_id: string | null; code_hash: string; expires_at: number; used_at: number | null; failed_attempts: number }>();
    const live =
      user !== null && user.code_id !== null && user.used_at === null && user.expires_at >= now &&
      user.failed_attempts < MAX_FAILED_ATTEMPTS && /^\d{6}$/.test(code);
    const matches = constantTimeEqual(await sha256Hex(`${user?.id ?? ""}:${code}`), live ? user.code_hash : "0".repeat(64));
    if (!live || !matches) {
      await c.env.DB.prepare("UPDATE sign_in_code SET failed_attempts = failed_attempts + 1 WHERE id = ?").bind(live ? user.code_id : "").run();
      await countTry(c.env.DB, network, now);
      return c.json({ error: "invalid_code" }, 401);
    }

    const token = randomToken();
    const lifetime = SESSION_LIFETIME[user.role];
    await c.env.DB.batch([
      c.env.DB.prepare("UPDATE sign_in_code SET used_at = ? WHERE id = ?").bind(now, user.code_id),
      c.env.DB.prepare("INSERT INTO user_session (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)").bind(
        await sha256Hex(token),
        user.id,
        now,
        now + lifetime,
      ),
      c.env.DB.prepare("UPDATE app_user SET last_sign_in_at = ? WHERE id = ?").bind(now, user.id),
    ]);
    setCookie(c, COOKIE, token, {
      httpOnly: true,
      secure: true,
      sameSite: "Lax",
      path: "/",
      maxAge: Math.floor(lifetime / 1000),
    });
    return c.json(toUser(user));
  });

  r.post("/auth/sign-out", async (c) => {
    const token = getCookie(c, COOKIE);
    if (token) await c.env.DB.prepare("DELETE FROM user_session WHERE token_hash = ?").bind(await sha256Hex(token)).run();
    deleteCookie(c, COOKIE, { path: "/" });
    return c.json({ ok: true });
  });

  return r;
}

/** Rejects requests without a live session for an active user; sets `c.var.user`, and `c.var.db`: the database as their business sees it. */
export const requireUser = createMiddleware<AppContext>(async (c, next) => {
  const token = getCookie(c, COOKIE);
  if (!token) return c.json({ error: "unauthenticated" }, 401);
  const row = await c.env.DB.prepare(
    `SELECT u.* FROM user_session s JOIN app_user u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > ? AND u.active = 1`,
  )
    .bind(await sha256Hex(token), c.var.deps.clock.now())
    .first<UserRow>();
  if (!row) return c.json({ error: "unauthenticated" }, 401);
  c.set("user", toUser(row));
  c.set("db", businessDb(c.env.DB, row.business_id));
  await next();
});

export const requireOwner = createMiddleware<AppContext>(async (c, next) => {
  if (!c.var.user.isOwner) return c.json({ error: "forbidden" }, 403);
  await next();
});

export const requireRole = (role: Role) =>
  createMiddleware<AppContext>(async (c, next) => {
    if (c.var.user.role !== role) return c.json({ error: "forbidden" }, 403);
    await next();
  });
