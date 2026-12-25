import { Hono } from "hono";
import type { AppContext } from "./app";

/** Serves a Visit photo to signed-in users with access to its Job. Photos are private: never cached by shared caches. */
export function photoRoutes() {
  const r = new Hono<AppContext>();

  r.get("/:id", async (c) => {
    const user = c.var.user;
    const photo = await c.var.db.prepare(
      `SELECT p.r2_key, p.content_type, v.job_id FROM visit_photo p JOIN visit v ON v.id = p.visit_id WHERE p.id = ? AND p.business_id = :business`,
    )
      .bind(c.req.param("id"))
      .first<{ r2_key: string; content_type: string; job_id: string }>();
    if (!photo) return c.json({ error: "not_found" }, 404);

    if (user.role === "technician") {
      const onJob = await c.var.db.prepare("SELECT 1 FROM visit WHERE job_id = ? AND technician_id = ? AND business_id = :business LIMIT 1").bind(photo.job_id, user.id).first();
      if (!onJob) return c.json({ error: "not_found" }, 404);
    }

    const object = await c.env.PHOTOS.get(photo.r2_key);
    if (!object) return c.json({ error: "not_found" }, 404);
    return new Response(object.body, {
      headers: {
        "content-type": photo.content_type,
        "cache-control": "private, max-age=3600",
        "x-content-type-options": "nosniff",
        "content-disposition": "inline",
      },
    });
  });

  return r;
}
