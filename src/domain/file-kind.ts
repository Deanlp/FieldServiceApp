/** What a file is by its first bytes, whatever its name says. Null when it is something that isn't known here. */
export type FileKind = "image/jpeg" | "image/png" | "image/webp" | "image/gif" | "image/heic" | "application/pdf" | "video/mp4" | "application/zip" | "application/x-ole-storage";

/** The pictures that every browser can show. */
export const SHOWN_AS_PHOTO: readonly string[] = ["image/jpeg", "image/png", "image/webp", "image/gif"];
/** As many bytes as `fileKind` needs. */
export const KIND_BYTES = 16;

export function fileKind(b: Uint8Array): FileKind | null {
  const text = (from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b[0] === 0x89 && text(1, 4) === "PNG") return "image/png";
  if (text(0, 4) === "RIFF" && text(8, 12) === "WEBP") return "image/webp";
  if (text(0, 4) === "GIF8") return "image/gif";
  if (text(0, 5) === "%PDF-") return "application/pdf";
  if (text(4, 8) === "ftyp") return /^(hei|hev|mif|msf)/.test(text(8, 11)) ? "image/heic" : "video/mp4";
  if (["moov", "wide", "mdat"].includes(text(4, 8))) return "video/mp4"; // older QuickTime
  if (text(0, 4) === "PK\u0003\u0004") return "application/zip"; // Word and Excel files too
  if (b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0) return "application/x-ole-storage"; // and older ones
  return null;
}

const PICTURE: FileKind[] = ["image/jpeg", "image/png", "image/webp", "image/gif", "image/heic"];
/** What a name promises. One kind of picture under the name of another opens all the same. */
const PROMISED: Record<string, FileKind[]> = {
  jpg: PICTURE, jpeg: PICTURE, jfif: PICTURE, png: PICTURE, webp: PICTURE, gif: PICTURE, heic: PICTURE, heif: PICTURE,
  pdf: ["application/pdf"], mp4: ["video/mp4"], mov: ["video/mp4"], m4v: ["video/mp4"], "3gp": ["video/mp4"],
  zip: ["application/zip"], docx: ["application/zip"], xlsx: ["application/zip"], pptx: ["application/zip"],
  doc: ["application/x-ole-storage"], xls: ["application/x-ole-storage"], msg: ["application/x-ole-storage"],
};

/** Whether a file opens as what its name says. A name that promises nothing known is taken as it is. */
export function opensAsNamed(name: string, kind: FileKind | null): boolean {
  const promised = PROMISED[/\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? ""];
  return !promised || (kind !== null && promised.includes(kind));
}
