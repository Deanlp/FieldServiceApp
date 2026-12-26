/**
 * Where a part on a Job stands (ADR 0025), in the order that it goes through. The Office moves it up to Arrived.
 * It is Fitted when the Technician finishes the Visit.
 */
export const PART_STATUSES = ["Needed", "Quoted", "Approved", "Ordered", "Arrived", "Fitted"] as const;
export type PartStatus = (typeof PART_STATUSES)[number];
/** Everything before Fitted: what the Parts screen shows. */
export const OPEN_STATUSES = PART_STATUSES.slice(0, -1);

const place = (s: PartStatus) => PART_STATUSES.indexOf(s);
export const isPartStatus = (v: unknown): v is PartStatus => PART_STATUSES.includes(v as PartStatus);
/** The step after or before this one that the Office can take, or null. */
export const nextStatus = (s: PartStatus) => (place(s) < place("Arrived") ? PART_STATUSES[place(s) + 1]! : null);
export const statusBefore = (s: PartStatus) => (s === "Fitted" || s === "Needed" ? null : PART_STATUSES[place(s) - 1]!);
/** Any step ahead, because not every part is quoted, and one step back for a mistake. */
export const mayMove = (from: PartStatus, to: PartStatus) => from !== "Fitted" && to !== "Fitted" && (place(to) > place(from) || to === statusBefore(from));
/** Every one of these is at least as far as `status`. */
export const allAt = (statuses: PartStatus[], status: PartStatus) => statuses.length > 0 && statuses.every((s) => place(s) >= place(status));

/** How many parts of a Job stand where. The ones that are fitted don't count: nothing waits for them. */
export interface PartCounts {
  needed: number;
  quoted: number;
  approved: number;
  ordered: number;
  arrived: number;
  /** When the first part that is ordered should arrive. */
  expected: string | null;
}
export const openParts = (p: PartCounts) => p.needed + p.quoted + p.approved + p.ordered + p.arrived;
export const allHere = (p: PartCounts) => p.arrived > 0 && p.arrived === openParts(p);
export function countParts(parts: { status: PartStatus; expected: string | null }[]): PartCounts {
  const count = (status: PartStatus) => parts.filter((p) => p.status === status).length;
  const dates = parts.flatMap((p) => (p.status === "Ordered" && p.expected ? [p.expected] : [])).sort();
  return { needed: count("Needed"), quoted: count("Quoted"), approved: count("Approved"), ordered: count("Ordered"), arrived: count("Arrived"), expected: dates[0] ?? null };
}
