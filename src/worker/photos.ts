import { Hono } from "hono";
import { isPhotoKind, photoName, type PhotoKind } from "../domain/photo";
import type { AppContext } from "./app";
import { requireRole } from "./auth";
import type { BusinessDb } from "./business";
import { jobNote, type Ctx } from "./jobs";
import { MAY_OPEN } from "./sql";

const MAX_PHOTO_BYTES = 6 * 1024 * 1024;
/** Far more than a Job needs. It stops a phone that goes wrong from filling the storage. */
const MAX_PHOTOS_PER_JOB = 100;

/** The kind of image these leading bytes really are, or null. */
function sniffImage(b: Uint8Array): "image/jpeg" | "image/png" | "image/webp" | null {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return "image/webp";
  return null;
}

/** A photo as the screens get it, the same for the Office and a Technician. */
export interface Photo {
  id: string;
  kind: PhotoKind | null;
  by: string;
  at: number;
  /** The person who asks added it by mistake, and can still take it away. */
  canRemove: boolean;
}

/** Whoever added a photo can take it away, until the report of its Visit is in or the Job is closed. Needs `photo p`, `job j` and `visit v`. */
const CAN_REMOVE = "(p.added_by = ? AND j.status != 'Closed' AND v.status IS NOT 'Done')";

/** Every photo of a Job, the last one first. */
export async function photosOf(db: BusinessDb, jobId: string, userId: string): Promise<Photo[]> {
  const { results } = await db
    .prepare(
      `SELECT p.id, p.kind, p.added_at, u.name, ${CAN_REMOVE} AS can_remove
       FROM photo p JOIN job j ON j.id = p.job_id JOIN app_user u ON u.id = p.added_by LEFT JOIN visit v ON v.id = p.visit_id
       WHERE p.job_id = ? AND p.business_id = :business ORDER BY p.kind_at DESC, p.rowid DESC`,
    )
    .bind(userId, jobId)
    .all<{ id: string; kind: PhotoKind | null; added_at: number; name: string; can_remove: number }>();
  return results.map((p) => ({ id: p.id, kind: p.kind, by: p.name, at: p.added_at, canRemove: p.can_remove === 1 }));
}

/**
 * Saves a photo on a Job. Its id is made on the phone, so that sending it again never adds it twice.
 * `visitOf` finds the Visit it belongs to, if any.
 */
async function addPhoto(c: Ctx, jobId: string, visitId: string | null) {
  const db = c.var.db;
  const me = c.var.user.id;
  const id = c.req.param("photo")!;
  if (!/^[0-9a-f-]{36}$/.test(id)) return c.json({ error: "invalid_photo_id" }, 400);
  const kind = c.req.query("kind");
  if (!isPhotoKind(kind)) return c.json({ error: "unknown_photo_kind" }, 400);

  const declared = (c.req.header("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  if (!["image/jpeg", "image/png", "image/webp"].includes(declared)) return c.json({ error: "unsupported_image" }, 415);
  if (Number(c.req.header("content-length") ?? 0) > MAX_PHOTO_BYTES) return c.json({ error: "photo_too_large" }, 413);
  const bytes = new Uint8Array(await c.req.arrayBuffer());
  if (bytes.byteLength > MAX_PHOTO_BYTES) return c.json({ error: "photo_too_large" }, 413);
  if (sniffImage(bytes) !== declared) return c.json({ error: "unsupported_image" }, 415);

  /** It is here already, from a try whose answer got lost. */
  const isHere = () => db.prepare("SELECT 1 FROM photo WHERE id = ? AND job_id = ? AND added_by = ? AND business_id = :business").bind(id, jobId, me).first();
  if (await isHere()) return c.json({ id });
  const { n } = (await db.prepare("SELECT COUNT(*) AS n FROM photo WHERE job_id = ? AND id NOT LIKE 'bigin-%' AND business_id = :business").bind(jobId).first<{ n: number }>())!;
  if (n >= MAX_PHOTOS_PER_JOB) return c.json({ error: "too_many_photos" }, 400);

  const key = `jobs/${jobId}/${me}/${id}`;
  await c.env.PHOTOS.put(key, bytes, { httpMetadata: { contentType: declared } });
  const now = c.var.deps.clock.now();
  const saved = await db
    .prepare("INSERT OR IGNORE INTO photo (id, business_id, job_id, visit_id, kind, kind_at, r2_key, content_type, size_bytes, added_by, added_at) VALUES (?, :business, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(id, jobId, visitId, kind, now, key, declared, bytes.byteLength, me, now)
    .run();
  if (saved.meta.changes > 0 || (await isHere())) return c.json({ id }, 201);
  await c.env.PHOTOS.delete(key); // Another photo has this id.
  return c.json({ error: "invalid_photo_id" }, 400);
}

/** Takes away a photo that the person added by mistake. */
async function removePhoto(c: Ctx, jobId: string) {
  const db = c.var.db;
  const photo = await db
    .prepare(
      `SELECT p.id, p.kind, p.r2_key, ${CAN_REMOVE} AS can_remove FROM photo p JOIN job j ON j.id = p.job_id LEFT JOIN visit v ON v.id = p.visit_id
       WHERE p.id = ? AND p.job_id = ? AND p.business_id = :business`,
    )
    .bind(c.var.user.id, c.req.param("photo")!, jobId)
    .first<{ id: string; kind: PhotoKind | null; r2_key: string; can_remove: number }>();
  if (!photo) return c.json({ error: "not_found" }, 404);
  if (photo.can_remove === 0) return c.json({ error: "photo_not_editable" }, 400);
  await db.batch([
    db.prepare("DELETE FROM photo WHERE id = ? AND business_id = :business").bind(photo.id),
    jobNote(c, jobId, "photo", `Photo removed: ${photoName(photo.kind)}`, "changes() > 0"),
  ]);
  await c.env.PHOTOS.delete(photo.r2_key);
  return c.json({ ok: true });
}

/** The Office's, under /jobs/:id/photos. */
export function jobPhotoRoutes() {
  const r = new Hono<AppContext>();
  r.use(requireRole("office"));
  const jobOf = async (c: Ctx) => (await c.var.db.prepare("SELECT id FROM job WHERE id = ? AND business_id = :business").bind(c.req.param("id")!).first<{ id: string }>())?.id;

  r.get("/:id/photos", async (c) => {
    const job = await jobOf(c);
    return job ? c.json(await photosOf(c.var.db, job, c.var.user.id)) : c.json({ error: "not_found" }, 404);
  });
  r.put("/:id/photos/:photo", async (c) => {
    const job = await jobOf(c);
    return job ? addPhoto(c, job, null) : c.json({ error: "not_found" }, 404);
  });
  r.delete("/:id/photos/:photo", async (c) => {
    const job = await jobOf(c);
    return job ? removePhoto(c, job) : c.json({ error: "not_found" }, 404);
  });

  /** Says what is on a photo, or corrects it. A rating plate then takes the place of the one before it. */
  r.patch("/:id/photos/:photo", async (c) => {
    const db = c.var.db;
    const { kind } = ((await c.req.json().catch(() => null)) ?? {}) as { kind?: unknown };
    const photo = await db
      .prepare("SELECT id, kind, job_id FROM photo WHERE id = ? AND job_id = ? AND business_id = :business")
      .bind(c.req.param("photo"), c.req.param("id"))
      .first<{ id: string; kind: PhotoKind | null; job_id: string }>();
    if (!photo) return c.json({ error: "not_found" }, 404);
    if (!isPhotoKind(kind)) return c.json({ error: "unknown_photo_kind" }, 400);
    if (kind !== photo.kind) {
      await db.batch([
        db.prepare("UPDATE photo SET kind = ?1, kind_at = ?2 WHERE id = ?3 AND kind IS NOT ?1 AND business_id = :business").bind(kind, c.var.deps.clock.now(), photo.id),
        jobNote(c, photo.job_id, "photo", `Photo: ${photo.kind ? photoName(photo.kind) : "not labelled"} → ${photoName(kind)}`, "changes() > 0"),
      ]);
    }
    return c.json({ ok: true });
  });

  return r;
}

/** A Technician's, under /my/jobs/:id/photos: on the Jobs they may open. */
export function myPhotoRoutes() {
  const r = new Hono<AppContext>();

  /** They may have been there with a Visit that the Office moved or took off since, or the Job may be closed by now, so a photo that comes late still counts (as in ADR 0019). */
  r.put("/jobs/:id/photos/:photo", async (c) => {
    const job = c.req.param("id");
    const visit = c.req.query("visit") ?? null;
    const theirs = await c.var.db
      .prepare(
        `SELECT (SELECT id FROM visit WHERE id = ?3 AND job_id = ?1 AND technician_id = ?2 AND business_id = :business) AS visit
         WHERE EXISTS (SELECT 1 FROM job WHERE id = ?1 AND business_id = :business AND ${MAY_OPEN("job.id", "?2")})
            OR EXISTS (SELECT 1 FROM job_assigned WHERE job_id = ?1 AND user_id = ?2 AND business_id = :business)
            OR EXISTS (SELECT 1 FROM visit_before WHERE job_id = ?1 AND technician_id = ?2 AND business_id = :business)`,
      )
      .bind(job, c.var.user.id, visit)
      .first<{ visit: string | null }>();
    return theirs ? addPhoto(c, job, theirs.visit) : c.json({ error: "not_found" }, 404);
  });
  r.delete("/jobs/:id/photos/:photo", (c) => removePhoto(c, c.req.param("id")));

  return r;
}

/** Serves a photo to signed-in users with access to its Job. Photos are private, and never kept on the device (see app.ts). */
export function photoRoutes() {
  const r = new Hono<AppContext>();

  r.get("/:id", async (c) => {
    const user = c.var.user;
    const photo = await c.var.db
      .prepare("SELECT r2_key, content_type, job_id FROM photo WHERE id = ? AND business_id = :business")
      .bind(c.req.param("id"))
      .first<{ r2_key: string; content_type: string; job_id: string }>();
    if (!photo) return c.json({ error: "not_found" }, 404);

    if (user.role === "technician") {
      const onJob = await c.var.db.prepare(`SELECT 1 FROM job WHERE id = ?1 AND business_id = :business AND ${MAY_OPEN("job.id", "?2")}`).bind(photo.job_id, user.id).first();
      if (!onJob) return c.json({ error: "not_found" }, 404);
    }

    const object = await c.env.PHOTOS.get(photo.r2_key);
    if (!object) return c.json({ error: "not_found" }, 404);
    return new Response(object.body, {
      headers: {
        "content-type": photo.content_type,
        "content-disposition": "inline",
      },
    });
  });

  return r;
}
