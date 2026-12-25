import type { BusinessDb } from "./business";
import { selectByIds } from "./by-ids";
import type { Stamp } from "./visits";

export interface Part {
  partNumber: string;
  description: string;
  quantity: number;
  /** Set when the part was picked from the Zoho Books item list. */
  itemId?: string | null;
  /** Ex-VAT ZAR from the item list at close-out. Office only: never sent to Technicians. */
  unitPrice?: number | null;
}

export interface CloseOut {
  workNotes: string | null;
  partsUsed: Part[];
  partsNeeded: Part[];
  photos: { id: string }[];
}

/**
 * What was recorded on each Visit: work notes, parts used and needed, and photo ids.
 * Prices are included only when `withPrices` is set (Office views).
 */
export async function closeOutsFor(db: BusinessDb, visitIds: string[], { withPrices = false } = {}): Promise<Map<string, CloseOut>> {
  const out = new Map<string, CloseOut>(visitIds.map((id) => [id, { workNotes: null, partsUsed: [], partsNeeded: [], photos: [] }]));
  if (visitIds.length === 0) return out;
  type PartRow = { visit_id: string; kind: "used" | "needed"; part_number: string; description: string; quantity: number; item_id: string | null; unit_price: number | null };
  const [notes, parts, photos] = await selectByIds<[{ id: string; work_notes: string | null }[], PartRow[], { id: string; visit_id: string }[]]>(
    db,
    visitIds,
    "SELECT id, work_notes FROM visit WHERE id IN (:ids) AND business_id = :business",
    "SELECT visit_id, kind, part_number, description, quantity, item_id, unit_price FROM visit_part WHERE visit_id IN (:ids) AND business_id = :business ORDER BY kind, position",
    "SELECT id, visit_id FROM visit_photo WHERE visit_id IN (:ids) AND business_id = :business ORDER BY created_at, rowid",
  );
  for (const n of notes) out.get(n.id)!.workNotes = n.work_notes;
  for (const p of parts) {
    const part: Part = { partNumber: p.part_number, description: p.description, quantity: p.quantity };
    if (withPrices && p.item_id) Object.assign(part, { itemId: p.item_id, unitPrice: p.unit_price });
    out.get(p.visit_id)![p.kind === "used" ? "partsUsed" : "partsNeeded"].push(part);
  }
  for (const ph of photos) out.get(ph.visit_id)!.photos.push({ id: ph.id });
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
    const itemId = typeof p?.itemId === "string" && p.itemId.trim() ? p.itemId.trim() : null;
    if ((itemId && itemId.length > 100) || !partNumber || !description || partNumber.length > 60 || description.length > 200 || !Number.isInteger(quantity) || quantity < 1 || quantity > 999) {
      throw new InvalidPart("invalid_part");
    }
    return itemId ? { partNumber, description, quantity, itemId } : { partNumber, description, quantity };
  });
}

export type { Stamp };
