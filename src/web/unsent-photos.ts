import { useEffect, useReducer } from "react";
import type { PhotoKind } from "../domain/photo";
import { ApiError, putPhoto } from "./api";
import { mayWorkLater } from "./unsent";

/**
 * Photos on their way to the server. They are kept only while the app is open, and never stored on the phone (ADR 0020).
 * They stay here when the person goes to another screen, so a slow photo never keeps anybody waiting.
 */

/** Where a photo goes. */
export interface PhotoFor {
  /** Who is signed in. */
  me: string;
  job: string;
  /** "/my/jobs/:id/photos" for a technician, and "/jobs/:id/photos" for the office. */
  path: string;
  visit?: string;
}
export interface UnsentPhoto extends PhotoFor {
  /** The photo's own id, so that the server adds it once however often it is sent. */
  id: string;
  kind: PhotoKind;
  blob: Blob | null;
  /** To show it with. Null until it is made smaller. */
  url: string | null;
  /** "waiting": it didn't go, and may go later. "refused": it can't go. "sent": the screen only has to load it. */
  state: "sending" | "waiting" | "refused" | "sent";
  problem?: string;
  /** It didn't go at least once. */
  failed?: true;
}

const CHANGED = "unsent-photos-changed";
/** Fired when the server has a photo, with the id of its job. */
export const PHOTO_SENT = "photo-sent";
/** The longest side after making it smaller. The small print on a rating plate has to stay readable. */
const LONGEST = 2000;
/** The phone couldn't open the picture that was chosen. */
export const UNREADABLE = "unreadable";

let photos: UnsentPhoto[] = [];
const change = (next: UnsentPhoto[]) => {
  photos = next;
  window.dispatchEvent(new Event(CHANGED));
};
const set = (id: string, changes: Partial<UnsentPhoto>) => change(photos.map((p) => (p.id === id ? { ...p, ...changes } : p)));

export function throwAway(id: string) {
  const url = photos.find((p) => p.id === id)?.url;
  if (url) URL.revokeObjectURL(url);
  change(photos.filter((p) => p.id !== id));
}

/** Makes a photo smaller, as a JPEG. Drawing it again also leaves out the place where it was taken. */
async function smaller(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, LONGEST / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const pen = canvas.getContext("2d")!;
  pen.imageSmoothingQuality = "high";
  pen.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("no picture"))), "image/jpeg", 0.85));
}

/** One at a time, because a phone's connection is slow. */
let line = Promise.resolve();
const inLine = (work: () => Promise<void>) => (line = line.then(work, work));

async function send(id: string) {
  const photo = photos.find((p) => p.id === id);
  if (!photo?.blob) return; // thrown away meanwhile
  try {
    await putPhoto(`${photo.path}/${id}?${new URLSearchParams({ kind: photo.kind, ...(photo.visit && { visit: photo.visit }) })}`, photo.blob);
    set(id, { state: "sent", blob: null });
    window.dispatchEvent(new CustomEvent(PHOTO_SENT, { detail: photo.job }));
    setTimeout(() => throwAway(id), 10_000); // By then the screen shows the one from the server.
  } catch (err) {
    set(id, mayWorkLater(err) ? { state: "waiting", failed: true } : { state: "refused", problem: (err as ApiError).code });
  }
}

export function addPhotos(files: File[], kind: PhotoKind, to: PhotoFor) {
  for (const file of files) {
    const id = crypto.randomUUID();
    change([...photos, { ...to, id, kind, blob: null, url: null, state: "sending" }]);
    void inLine(async () => {
      try {
        const blob = await smaller(file);
        set(id, { blob, url: URL.createObjectURL(blob) });
      } catch {
        return set(id, { state: "refused", problem: UNREADABLE });
      }
      await send(id);
    });
  }
}

/** Sends the ones that didn't go once more. */
export function sendAgain(me: string) {
  for (const { id } of photos.filter((p) => p.me === me && p.state === "waiting")) {
    set(id, { state: "sending" });
    void inLine(() => send(id));
  }
}

export const unsentPhotos = (me: string) => photos.filter((p) => p.me === me && p.state !== "sent");

/** Somebody's photos that are on their way, and those that arrived a moment ago, kept up to date on the screen. */
export function useUnsentPhotos(me: string): UnsentPhoto[] {
  const [, look] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    window.addEventListener(CHANGED, look);
    return () => window.removeEventListener(CHANGED, look);
  }, []);
  return photos.filter((p) => p.me === me);
}
