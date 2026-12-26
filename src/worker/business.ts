/**
 * Every record belongs to a business (ADR 0010). This is the one place that says which.
 *
 * `requireUser` makes `c.var.db` from the signed-in user's business, and every route uses that
 * instead of `c.env.DB`. Write `:business` where a query needs the business id: it is filled in
 * here, never passed in, so nothing the browser sends can change it. A query on a table that has a
 * business_id fails if it leaves `:business` out.
 */

/** The business the app started with (migration 0016). The first owner is set up in it. */
export const FIRST_BUSINESS = "happy-appliances";

/** The Zoho Books and Bigin keys on the Worker are the first business's own, so no other business may use them. */
export const hasOutsideAccounts = (db: BusinessDb) => db.businessId === FIRST_BUSINESS;

/** Tables with a business_id. The others hang off one of these, or hold nothing of a business. */
const OWNED = new Set([
  "app_user", "contact", "job", "visit", "part", "part_event", "photo", "picklist_item", "app_setting", "ledger_item", "partner",
  "contact_company", "contact_bigin", "bigin_run", "bigin_note", "bigin_seen",
  "job_bigin", "visit_bigin", "client_message", "visit_before", "todo", "job_assigned", "job_reader_use", "contact_event", "book_number",
  "bigin_file", "bigin_backup", "bigin_backup_list", "bigin_switch", "job_checked", "clean_up", "deleted_jobs",
]);

/** The database as one business sees it. */
export interface BusinessDb {
  readonly businessId: string;
  prepare(sql: string): D1PreparedStatement;
  batch: D1Database["batch"];
}

export function businessDb(db: D1Database, businessId: string): BusinessDb {
  if (!businessId) throw new Error("A business is needed to use the database");
  return {
    businessId,
    batch: (statements) => db.batch(statements),
    prepare(sql) {
      const { text, values, usesBusiness } = numbered(sql);
      if (!usesBusiness) {
        const owned = ownedTable(sql);
        if (owned) throw new Error(`This query uses ${owned} without :business`);
        return db.prepare(sql);
      }
      const statement = db.prepare(text);
      const bind = (...given: unknown[]) => {
        if (given.length !== values) throw new Error(`This query needs ${values} values, not ${given.length}`);
        return statement.bind(...given, businessId); // the business id goes after the query's own values
      };
      // A query with values of its own can only run once they are bound.
      return values === 0 ? Object.assign(bind(), { bind }) : ({ bind } as D1PreparedStatement);
    },
  };
}

/** Every business, for work that runs without a signed-in user. */
export async function allBusinesses(db: D1Database): Promise<BusinessDb[]> {
  const { results } = await db.prepare("SELECT id FROM business ORDER BY created_at, id").all<{ id: string }>();
  return results.map((b) => businessDb(db, b.id));
}

const QUOTED = /('(?:[^']|'')*')/;

function ownedTable(sql: string): string | undefined {
  for (const [, table] of sql.matchAll(/\b(?:from|join|into|update)\s+"?(\w+)/gi)) if (OWNED.has(table!)) return table;
  return undefined;
}

/** Gives every `?` its number, and `:business` the number after the last one. Text in quotes is left alone. */
function numbered(sql: string) {
  const parts = sql.split(QUOTED);
  const code = parts.filter((_, i) => i % 2 === 0).join(" ");
  const usesBusiness = /:business\b/.test(code);
  const own = [...code.matchAll(/\?(\d*)/g)].map((m) => m[1]!);
  const plain = own.filter((n) => n === "").length;
  if (usesBusiness && plain > 0 && plain < own.length) throw new Error("Use either ? or ?1 in a query, not both");
  const values = plain > 0 ? plain : Math.max(0, ...own.map(Number));
  let next = 0;
  const text = parts
    .map((part, i) => (i % 2 === 1 ? part : part.replace(/\?(?!\d)/g, () => `?${++next}`).replace(/:business\b/g, `?${values + 1}`)))
    .join("");
  return { text, values, usesBusiness };
}
