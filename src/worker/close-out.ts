import type { Stamp } from "./visits";

export interface Part {
  partNumber: string;
  description: string;
  quantity: number;
}

export interface CloseOut {
  workNotes: string | null;
  partsUsed: Part[];
  partsNeeded: Part[];
  photos: { id: string }[];
}

/** What was recorded on each Visit: work notes, parts used and needed, and photo ids. */
export async function closeOutsFor(db: D1Database, visitIds: string[]): Promise<Map<string, CloseOut>> {
  const out = new Map<string, CloseOut>(visitIds.map((id) => [id, { workNotes: null, partsUsed: [], partsNeeded: [], photos: [] }]));
  if (visitIds.length === 0) return out;
  const marks = visitIds.map(() => "?").join(",");
  const [notes, parts, photos] = await db.batch([
    db.prepare(`SELECT id, work_notes FROM visit WHERE id IN (${marks})`).bind(...visitIds),
    db.prepare(`SELECT visit_id, kind, part_number, description, quantity FROM visit_part WHERE visit_id IN (${marks}) ORDER BY kind, position`).bind(...visitIds),
    db.prepare(`SELECT id, visit_id FROM visit_photo WHERE visit_id IN (${marks}) ORDER BY created_at, rowid`).bind(...visitIds),
  ]);
  for (const n of notes!.results as { id: string; work_notes: string | null }[]) out.get(n.id)!.workNotes = n.work_notes;
  for (const p of parts!.results as { visit_id: string; kind: "used" | "needed"; part_number: string; description: string; quantity: number }[]) {
    out.get(p.visit_id)![p.kind === "used" ? "partsUsed" : "partsNeeded"].push({ partNumber: p.part_number, description: p.description, quantity: p.quantity });
  }
  for (const ph of photos!.results as { id: string; visit_id: string }[]) out.get(ph.visit_id)!.photos.push({ id: ph.id });
  return out;
}

export class InvalidPart extends Error {}

export function parseParts(raw: unknown): Part[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > 50) throw new InvalidPart("invalid_part");
  return raw.map((p) => {
    const partNumber = typeof p?.partNumber === "string" ? p.partNumber.trim() : "";
    const description = typeof p?.description === "string" ? p.description.trim() : "";
    const quantity = p?.quantity;
    if (!partNumber || !description || partNumber.length > 60 || description.length > 200 || !Number.isInteger(quantity) || quantity < 1 || quantity > 999) {
      throw new InvalidPart("invalid_part");
    }
    return { partNumber, description, quantity };
  });
}

export type { Stamp };
