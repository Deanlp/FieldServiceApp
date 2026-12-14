import { Hono } from "hono";
import { LedgerError, type Ledger, type LedgerContact } from "./adapters";
import type { AppContext } from "./app";
import { requireRole } from "./auth";
import { loadContacts } from "./contacts";

/**
 * The Zoho Books link: one-way Contact pushes with a visible, retried status
 * (ADR 0005), and a local copy of the item list for parts entry.
 */

export const ZOHO_BOOKS = "zoho_books";

export interface SyncStatus {
  status: "pending" | "ok" | "failed";
  externalId: string | null;
  lastError: string | null;
  lastAttemptAt: number | null;
  nextAttemptAt: number | null;
  syncedAt: number | null;
}

type SyncRow = {
  contact_id: string;
  external_id: string | null;
  external_person_id: string | null;
  status: SyncStatus["status"];
  attempts: number;
  last_error: string | null;
  last_attempt_at: number | null;
  next_attempt_at: number | null;
  synced_at: number | null;
};

const MINUTE = 60_000;
/** Wait before automatic retry n (after n failures). After the last one, only the Office's Retry tries again. */
const BACKOFF = [5, 15, 60, 180, 720, 1440].map((m) => m * MINUTE);

const toStatus = (r: SyncRow): SyncStatus => ({
  status: r.status,
  externalId: r.external_id,
  lastError: r.last_error,
  lastAttemptAt: r.last_attempt_at,
  nextAttemptAt: r.next_attempt_at,
  syncedAt: r.synced_at,
});

async function syncRow(db: D1Database, contactId: string) {
  return db.prepare("SELECT * FROM contact_sync WHERE contact_id = ? AND system = ?").bind(contactId, ZOHO_BOOKS).first<SyncRow>();
}

export async function ledgerSyncStatus(db: D1Database, contactId: string): Promise<SyncStatus | null> {
  const r = await syncRow(db, contactId);
  return r ? toStatus(r) : null;
}

async function ledgerContact(db: D1Database, contactId: string): Promise<LedgerContact | null> {
  const [c] = await loadContacts(db, [contactId]);
  if (!c) return null;
  return { appId: c.id, kind: c.kind, name: c.name, email: c.email, phones: c.phones, address: c.addresses[0] ?? null };
}

/**
 * Pushes one Contact to Zoho Books now: update if already linked, otherwise
 * link to an existing Zoho contact with the same phone or email, otherwise create.
 * Never throws for a ledger failure; the failure is recorded and a retry scheduled.
 * Quotes and invoices call this before they need the Payer in Zoho.
 */
export async function pushContactToLedger(db: D1Database, ledger: Ledger, contactId: string, now: number): Promise<SyncStatus | null> {
  const contact = await ledgerContact(db, contactId);
  if (!contact) return null;
  const row = await syncRow(db, contactId);
  try {
    let ref;
    if (row?.external_id) {
      ref = await ledger.updateContact({ contactId: row.external_id, personId: row.external_person_id }, contact);
    } else {
      const existing = await ledger.findContact({ phones: contact.phones, email: contact.email });
      ref = existing ? await ledger.updateContact({ contactId: existing, personId: null }, contact) : await ledger.createContact(contact);
    }
    await db
      .prepare(
        `INSERT INTO contact_sync (contact_id, system, external_id, external_person_id, status, attempts, last_error, last_attempt_at, next_attempt_at, synced_at)
         VALUES (?1, ?2, ?3, ?4, 'ok', 0, NULL, ?5, NULL, ?5)
         ON CONFLICT (contact_id, system) DO UPDATE SET external_id = ?3, external_person_id = ?4, status = 'ok', attempts = 0,
           last_error = NULL, last_attempt_at = ?5, next_attempt_at = NULL, synced_at = ?5`,
      )
      .bind(contactId, ZOHO_BOOKS, ref.contactId, ref.personId, now)
      .run();
  } catch (e) {
    const retryable = e instanceof LedgerError ? e.retryable : true;
    const message = e instanceof Error ? e.message : String(e);
    if (!(e instanceof LedgerError)) console.error("Unexpected error pushing a Contact to Zoho Books", e);
    const attempts = (row?.attempts ?? 0) + 1;
    const next = retryable && attempts <= BACKOFF.length ? now + BACKOFF[attempts - 1]! : null;
    await db
      .prepare(
        `INSERT INTO contact_sync (contact_id, system, status, attempts, last_error, last_attempt_at, next_attempt_at)
         VALUES (?1, ?2, 'failed', ?3, ?4, ?5, ?6)
         ON CONFLICT (contact_id, system) DO UPDATE SET status = 'failed', attempts = ?3, last_error = ?4, last_attempt_at = ?5, next_attempt_at = ?6`,
      )
      .bind(contactId, ZOHO_BOOKS, attempts, message.slice(0, 500), now, next)
      .run();
  }
  return ledgerSyncStatus(db, contactId);
}

/** After a Contact is edited: if it is already in Zoho Books (or on its way), push the change. */
export async function contactChanged(db: D1Database, ledger: Ledger, contactId: string, now: number) {
  const row = await syncRow(db, contactId);
  if (!row) return; // never needed in Zoho Books yet: nothing to update
  await db.prepare("UPDATE contact_sync SET status = 'pending', next_attempt_at = ? WHERE contact_id = ? AND system = ?").bind(now, contactId, ZOHO_BOOKS).run();
  await pushContactToLedger(db, ledger, contactId, now);
}

/** Retries pushes that are due. Run on a schedule. */
export async function retryDueLedgerPushes(db: D1Database, ledger: Ledger, now: number, limit = 20) {
  const { results } = await db
    .prepare("SELECT contact_id FROM contact_sync WHERE system = ? AND status != 'ok' AND next_attempt_at IS NOT NULL AND next_attempt_at <= ? ORDER BY next_attempt_at LIMIT ?")
    .bind(ZOHO_BOOKS, now, limit)
    .all<{ contact_id: string }>();
  for (const r of results) await pushContactToLedger(db, ledger, r.contact_id, now);
  return results.length;
}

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
