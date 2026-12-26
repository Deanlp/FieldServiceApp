import { countParts, type PartCounts, type PartStatus } from "../domain/part-status";
import type { Ctx } from "./jobs";

/** What the Job page, the messages and the moves all need of parts. Imports no route, so that any of them can use it. */

/** How many parts of a Job stand where, as text for `readCounts`. `job` stands for its id in the query. */
export const PART_COUNTS = (job: string) =>
  `(SELECT json_group_array(json_object('status', status, 'expected', expected_date)) FROM part WHERE job_id = ${job} AND status != 'Fitted')`;
export const readCounts = (counts: string): PartCounts => countParts(JSON.parse(counts) as { status: PartStatus; expected: string | null }[]);

/**
 * Moves the parts that `which` picks, with a line for each on who did it and when. `which` is SQL about `part`, with its values.
 * The lines go first and the parts follow them, so that two people at once can't move a part twice.
 */
export function movedTo(c: Ctx, jobId: string, to: PartStatus, which: string, values: unknown[]): D1PreparedStatement[] {
  const db = c.var.db;
  const move = crypto.randomUUID();
  return [
    db
      .prepare(`INSERT INTO part_event (id, business_id, part_id, at, by_user, status) SELECT ? || part.id, :business, part.id, ?, ?, ? FROM part WHERE part.job_id = ? AND ${which} AND part.business_id = :business`)
      .bind(`${move}-`, c.var.deps.clock.now(), c.var.user.id, to, jobId, ...values),
    db.prepare("UPDATE part SET status = ? WHERE job_id = ? AND EXISTS (SELECT 1 FROM part_event e WHERE e.id = ? || part.id) AND business_id = :business").bind(to, jobId, `${move}-`),
  ];
}
