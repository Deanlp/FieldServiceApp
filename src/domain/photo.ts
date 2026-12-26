/** What is on a photo. Null for one that nobody has said it of yet, such as a photo from Bigin. */
export const PHOTO_KINDS = ["plate", "release", "fault", "appliance"] as const;
export type PhotoKind = (typeof PHOTO_KINDS)[number];
export const isPhotoKind = (v: unknown): v is PhotoKind => PHOTO_KINDS.includes(v as PhotoKind);

export const PHOTO_NAMES: Record<PhotoKind, string> = { plate: "Rating plate", release: "Release form", fault: "Fault", appliance: "Appliance" };
export const photoName = (kind: PhotoKind | null) => (kind ? PHOTO_NAMES[kind] : "Photo");

/** The kinds with a place of their own at the top of a Job. The release form only when the Job's partner asks for it. */
export const slotsOf = (showsReleaseForm: boolean): PhotoKind[] => (showsReleaseForm ? ["plate", "release"] : ["plate"]);

/** A Job's photos, the last one first, in their places. The first one in a slot is the one that counts, and the others are earlier versions. */
export function arrange<P extends { kind: PhotoKind | null }>(photos: P[], showsReleaseForm: boolean): { slots: { kind: PhotoKind; photos: P[] }[]; others: P[] } {
  const kinds = slotsOf(showsReleaseForm);
  return {
    slots: kinds.map((kind) => ({ kind, photos: photos.filter((p) => p.kind === kind) })),
    others: photos.filter((p) => p.kind === null || !kinds.includes(p.kind)),
  };
}
