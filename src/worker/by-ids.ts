import type { BusinessDb } from "./business";

/** D1 accepts at most 100 bound values in one query. This leaves room for the business id. */
export const MAX_IDS = 90;

/**
 * Runs queries for any number of ids. Write the list as `IN (:ids)`; long lists are split
 * into groups. Everything runs in one batch, so all queries see the same data.
 * Rows of the same id keep the query's ORDER BY; ids in different groups come back in the order given.
 */
export async function selectByIds<T extends unknown[][]>(db: BusinessDb, ids: string[], ...queries: { [K in keyof T]: string }): Promise<T> {
  const unique = [...new Set(ids)];
  const out: unknown[][] = queries.map(() => []);
  if (unique.length > 0) {
    const statements: D1PreparedStatement[] = [];
    for (let i = 0; i < unique.length; i += MAX_IDS) {
      const group = unique.slice(i, i + MAX_IDS);
      const marks = group.map(() => "?").join(",");
      for (const sql of queries) statements.push(db.prepare(sql.replace(":ids", marks)).bind(...group));
    }
    const results = await db.batch(statements);
    results.forEach((r, i) => {
      for (const row of r.results) out[i % queries.length]!.push(row);
    });
  }
  return out as T;
}
