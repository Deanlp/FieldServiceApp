import { Hono } from "hono";
import { LedgerError, type Ledger } from "./adapters";
import type { AppContext } from "./app";
import { requireRole } from "./auth";

/** The Zoho Books item list: a local copy for parts entry. (Contact pushes live in contact-sync.ts.) */

// ---- Item list ----

export interface ItemListStatus {
  count: number;
  refreshedAt: number | null;
  lastError: string | null;
}

async function setSetting(db: D1Database, key: string, value: string | null) {
  if (value === null) return db.prepare("DELETE FROM app_setting WHERE key = ?").bind(key).run();
  return db.prepare("INSERT INTO app_setting (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").bind(key, value).run();
}

export async function itemListStatus(db: D1Database): Promise<ItemListStatus> {
  const [count, refreshed, error] = await db.batch([
    db.prepare("SELECT COUNT(*) AS n FROM ledger_item"),
    db.prepare("SELECT value FROM app_setting WHERE key = 'ledger_items_refreshed_at'"),
    db.prepare("SELECT value FROM app_setting WHERE key = 'ledger_items_last_error'"),
  ]);
  const n = (count!.results[0] as { n: number } | undefined)?.n ?? 0;
  const at = (refreshed!.results[0] as { value: string } | undefined)?.value;
  const err = (error!.results[0] as { value: string } | undefined)?.value;
  return { count: n, refreshedAt: at ? Number(at) : null, lastError: err ?? null };
}

/** Replaces the local item list with Zoho's. On failure the old copy is kept and the error recorded. */
export async function refreshItemList(db: D1Database, ledger: Ledger, now: number): Promise<ItemListStatus> {
  try {
    const items = await ledger.listItems();
    const statements = [
      db.prepare("DELETE FROM ledger_item"),
      ...items.map((i) =>
        db
          .prepare("INSERT OR REPLACE INTO ledger_item (item_id, sku, name, description, rate, unit, synced_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
          .bind(i.itemId, i.sku, i.name, i.description, i.rate, i.unit, now),
      ),
      db.prepare("INSERT INTO app_setting (key, value) VALUES ('ledger_items_refreshed_at', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").bind(String(now)),
      db.prepare("DELETE FROM app_setting WHERE key = 'ledger_items_last_error'"),
    ];
    await db.batch(statements); // one transaction: searchers never see a half-loaded list
  } catch (e) {
    if (!(e instanceof LedgerError)) console.error("Unexpected error refreshing the Zoho Books item list", e);
    await setSetting(db, "ledger_items_last_error", e instanceof Error ? e.message.slice(0, 500) : String(e));
  }
  return itemListStatus(db);
}

/** Price and canonical details of items, by id, for parts entered from the item list. */
export async function itemsById(db: D1Database, ids: string[]) {
  const out = new Map<string, { rate: number }>();
  const unique = [...new Set(ids)];
  if (unique.length === 0) return out;
  const { results } = await db
    .prepare(`SELECT item_id, rate FROM ledger_item WHERE item_id IN (${unique.map(() => "?").join(",")})`)
    .bind(...unique)
    .all<{ item_id: string; rate: number }>();
  for (const r of results) out.set(r.item_id, { rate: r.rate });
  return out;
}

/** Search the item list (both roles; prices only for the Office) and manage it (Office). */
export function itemRoutes() {
  const r = new Hono<AppContext>();

  r.get("/", async (c) => {
    const q = (c.req.query("q") ?? "").trim().replace(/[%_\\]/g, "");
    if (q.length < 2) return c.json([]);
    const { results } = await c.env.DB.prepare(
      `SELECT item_id, sku, name, description, rate, unit FROM ledger_item
       WHERE sku LIKE ?1 OR name LIKE ?1 OR description LIKE ?1
       ORDER BY CASE WHEN sku = ?2 COLLATE NOCASE THEN 0 WHEN sku LIKE ?3 THEN 1 ELSE 2 END, name
       LIMIT 20`,
    )
      .bind(`%${q}%`, q, `${q}%`)
      .all<{ item_id: string; sku: string | null; name: string; description: string | null; rate: number; unit: string | null }>();
    const office = c.var.user.role === "office";
    return c.json(
      results.map((i) => ({
        itemId: i.item_id,
        partNumber: i.sku ?? i.name,
        description: i.name,
        unit: i.unit,
        ...(office ? { rate: i.rate } : {}),
      })),
    );
  });

  r.get("/status", requireRole("office"), async (c) => c.json(await itemListStatus(c.env.DB)));

  r.post("/refresh", requireRole("office"), async (c) => c.json(await refreshItemList(c.env.DB, c.var.deps.ledger, c.var.deps.clock.now())));

  return r;
}
