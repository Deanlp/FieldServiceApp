import { Hono } from "hono";
import type { AppContext } from "./app";
import type { BusinessDb } from "./business";
import { applyJobEvent, recordJobNote, type Ctx } from "./jobs";
import { closeOutsFor, InvalidPart, parseParts, type Part } from "./close-out";
import { itemsById } from "./ledger";
import { canonicalPicklistValue } from "./picklists";
import { InvalidKm, parseKm } from "./travel";
import { describeSlot, stampsFor, type Stamp } from "./visits";
import { TECHNICIAN_NAME } from "./sql";

const MAX_PHOTO_BYTES = 6 * 1024 * 1024;
const MAX_PHOTOS_PER_VISIT = 12;

/** The kind of image these leading bytes really are, or null. */
function sniffImage(b: Uint8Array): "image/jpeg" | "image/png" | "image/webp" | null {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return "image/webp";
  return null;
}

const NEXT: Record<string, "On my way" | "On site" | "Done" | null> = { Scheduled: "On my way", "On my way": "On site", "On site": "Done", Done: null };
const PREVIOUS: Record<string, string> = { "On my way": "Scheduled", "On site": "On my way", Done: "On site" };
const UNDO_WINDOW_MS = 2 * 60_000;

class Invalid extends Error {}

function parseLocation(raw: unknown): { lat: number; lng: number; accuracy: number | null } | null {
  if (raw === undefined || raw === null) return null;
  const l = raw as { lat?: unknown; lng?: unknown; accuracyMeters?: unknown };
  if (typeof l.lat !== "number" || typeof l.lng !== "number" || !Number.isFinite(l.lat) || !Number.isFinite(l.lng) || Math.abs(l.lat) > 90 || Math.abs(l.lng) > 180) {
    throw new Invalid("invalid_location");
  }
  const acc = typeof l.accuracyMeters === "number" && Number.isFinite(l.accuracyMeters) && l.accuracyMeters >= 0 ? l.accuracyMeters : null;
  return { lat: l.lat, lng: l.lng, accuracy: acc };
}

async function ownVisit(db: BusinessDb, visitId: string, userId: string) {
  return db
    .prepare(
      `SELECT v.id, v.job_id, v.date, v.start_time, v.status, u.name AS technician_name
       FROM visit v JOIN app_user u ON u.id = v.technician_id WHERE v.id = ? AND v.technician_id = ? AND v.business_id = :business`,
    )
    .bind(visitId, userId)
    .first<{ id: string; job_id: string; date: string; start_time: string; status: string; technician_name: string }>();
}

function savePosition(db: BusinessDb, visitId: string, loc: { lat: number; lng: number; accuracy: number | null }, at: number) {
  return db
    .prepare(
      `INSERT INTO visit_position (visit_id, lat, lng, accuracy_meters, at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (visit_id) DO UPDATE SET lat = excluded.lat, lng = excluded.lng, accuracy_meters = excluded.accuracy_meters, at = excluded.at`,
    )
    .bind(visitId, loc.lat, loc.lng, loc.accuracy, at);
}

async function statusState(db: BusinessDb, visitId: string, status: string, now: number) {
  const stamps: Stamp[] = (await stampsFor(db, [visitId])).get(visitId) ?? [];
  const last = stamps[stamps.length - 1];
  return { id: visitId, status, nextStatus: NEXT[status] ?? null, canUndo: !!last && now - last.at <= UNDO_WINDOW_MS, stamps };
}

/**
 * Someone's own work, whatever their role: only Visits assigned to them, and only what is
 * needed on site. Payer, Partner, references, pricing and the Customer's
 * email are deliberately never selected here (POPIA: need-to-know).
 */
export function myRoutes() {
  const r = new Hono<AppContext>();

  /** The Jobs they have a Visit on, newest first, each with the last of those Visits. */
  r.get("/jobs", async (c) => {
    const { results } = await c.var.db
      .prepare(
        `SELECT j.number, j.status, j.appliance_type, j.brand, j.service_suburb, cu.name AS customer_name, v.id AS visit_id, v.date
         FROM visit v JOIN job j ON j.id = v.job_id JOIN contact cu ON cu.id = j.customer_id
         WHERE v.technician_id = ?1 AND v.business_id = :business
           AND v.id = (SELECT o.id FROM visit o WHERE o.job_id = v.job_id AND o.technician_id = ?1 ORDER BY o.date DESC, o.start_time DESC, o.id LIMIT 1)
         ORDER BY v.date DESC, v.start_time DESC LIMIT 200`,
      )
      .bind(c.var.user.id)
      .all<{ number: number; status: string; appliance_type: string; brand: string | null; service_suburb: string; customer_name: string; visit_id: string; date: string }>();
    return c.json(
      results.map((j) => ({
        number: j.number,
        status: j.status,
        applianceType: j.appliance_type,
        brand: j.brand,
        suburb: j.service_suburb,
        customerName: j.customer_name,
        lastVisit: { id: j.visit_id, date: j.date },
      })),
    );
  });

  r.get("/visits", async (c) => {
    const date = c.req.query("date") ?? capeTownDate(c.var.deps.clock.now());
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return c.json({ error: "invalid_date" }, 400);
    const { results } = await c.var.db.prepare(
      `SELECT v.id, v.date, v.start_time, v.duration_minutes, v.status,
              j.number, j.service_suburb, j.appliance_type, j.reported_fault, cu.name AS customer_name
       FROM visit v JOIN job j ON j.id = v.job_id JOIN contact cu ON cu.id = j.customer_id
       WHERE v.technician_id = ? AND v.date = ? AND v.business_id = :business ORDER BY v.start_time, v.created_at`,
    )
      .bind(c.var.user.id, date)
      .all<{ id: string; date: string; start_time: string; duration_minutes: number; status: string; number: number; service_suburb: string; appliance_type: string; reported_fault: string; customer_name: string }>();
    return c.json(
      results.map((v) => ({
        id: v.id,
        date: v.date,
        startTime: v.start_time || null,
        durationMinutes: v.duration_minutes,
        status: v.status,
        jobNumber: v.number,
        customerName: v.customer_name,
        suburb: v.service_suburb,
        applianceType: v.appliance_type,
        reportedFault: v.reported_fault,
      })),
    );
  });

  r.post("/visits/:id/status", async (c) => {
    const db = c.var.db;
    const { features } = c.var.deps;
    const visit = await ownVisit(db, c.req.param("id"), c.var.user.id);
    if (!visit) return c.json({ error: "not_found" }, 404);
    const b = ((await c.req.json().catch(() => null)) ?? {}) as { to?: unknown; location?: unknown };
    let loc;
    try {
      loc = features.liveMap ? parseLocation(b.location) : null; // never kept while the live map is off
    } catch (e) {
      if (e instanceof Invalid) return c.json({ error: e.message }, 400);
      throw e;
    }
    const to = typeof b.to === "string" ? b.to : "";
    if (to === "Done" && visit.status === "On site") return c.json({ error: "close_out_required" }, 400);
    if (NEXT[visit.status] !== to) return c.json({ error: "transition_not_allowed" }, 400);

    const now = c.var.deps.clock.now();
    await db.batch([
      db.prepare("UPDATE visit SET status = ? WHERE id = ? AND business_id = :business").bind(to, visit.id),
      db
        .prepare("INSERT INTO visit_stamp (id, visit_id, status, at, lat, lng, accuracy_meters) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .bind(crypto.randomUUID(), visit.id, to, now, loc?.lat ?? null, loc?.lng ?? null, loc?.accuracy ?? null),
      // On the way: the tap's location is the first live position. Arrived: it is deleted.
      to === "On my way" && loc ? savePosition(db, visit.id, loc, now) : db.prepare("DELETE FROM visit_position WHERE visit_id = ?").bind(visit.id),
    ]);
    const slot = `${describeSlot(visit.date, visit.start_time)} Visit`;
    const who = visit.technician_name;
    await recordJobNote(c as unknown as Ctx, visit.job_id, "visit", to === "On my way" ? `${who} is on the way (${slot})` : to === "On site" ? `${who} arrived on site (${slot})` : `${who} finished the Visit (${slot})`);
    return c.json(await statusState(db, visit.id, to, now));
  });

  r.get("/fault-categories", async (c) => {
    const { results } = await c.var.db.prepare("SELECT value FROM picklist_item WHERE list = 'fault_category' AND business_id = :business ORDER BY position, value").all<{ value: string }>();
    return c.json(results.map((r) => r.value));
  });

  r.post("/visits/:id/close-out", async (c) => {
    const db = c.var.db;
    const { features } = c.var.deps;
    const visit = await ownVisit(db, c.req.param("id"), c.var.user.id);
    if (!visit) return c.json({ error: "not_found" }, 404);
    if (visit.status !== "On site") return c.json({ error: "transition_not_allowed" }, 400);

    const b = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    let loc;
    let used, needed;
    let km: number | null | undefined;
    try {
      loc = features.liveMap ? parseLocation(b.location) : null; // never kept while the live map is off
      used = parseParts(b.partsUsed);
      needed = parseParts(b.partsNeeded);
      km = features.travelKm ? parseKm(b.roundTripKm) : undefined;
    } catch (e) {
      if (e instanceof Invalid || e instanceof InvalidPart || e instanceof InvalidKm) return c.json({ error: e.message }, 400);
      throw e;
    }
    const workNotes = typeof b.workNotes === "string" ? b.workNotes.trim() : "";
    if (!workNotes) return c.json({ error: "work_notes_required" }, 400);
    if (workNotes.length > 4000) return c.json({ error: "work_notes_too_long" }, 400);
    let faultCategory: string | null = null;
    if (typeof b.faultCategory === "string" && b.faultCategory.trim()) {
      faultCategory = await canonicalPicklistValue(db, "fault_category", b.faultCategory);
      if (!faultCategory) return c.json({ error: "unknown_fault_category" }, 400);
    }

    const now = c.var.deps.clock.now();
    // Parts picked from the item list keep their link and take the item's price; an id that is
    // no longer on the list (refreshed meanwhile) is saved as a typed-in part.
    const items = await itemsById(db, features.itemSearch ? [...used, ...needed].flatMap((p) => (p.itemId ? [p.itemId] : [])) : []);
    const partRow = (kind: "used" | "needed", p: Part, i: number) => {
      const item = p.itemId ? items.get(p.itemId) : undefined;
      return db
        .prepare("INSERT INTO visit_part (id, business_id, visit_id, kind, position, part_number, description, quantity, item_id, unit_price) VALUES (?, :business, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(crypto.randomUUID(), visit.id, kind, i, p.partNumber, p.description, p.quantity, item ? p.itemId : null, item ? item.rate : null);
    };
    await db.batch([
      db.prepare("UPDATE visit SET status = 'Done', work_notes = ? WHERE id = ? AND status = 'On site' AND business_id = :business").bind(workNotes, visit.id),
      ...used.map((p, i) => partRow("used", p, i)),
      ...needed.map((p, i) => partRow("needed", p, i)),
      ...(faultCategory ? [db.prepare("UPDATE job SET fault_category = ? WHERE id = ? AND business_id = :business").bind(faultCategory, visit.job_id)] : []),
      // The Technician corrects the round trip (a detour, a road closed): theirs replaces the calculated figure.
      ...(typeof km === "number"
        ? [
            db
              .prepare(
                `UPDATE visit SET outbound_km = NULL, return_km = NULL, round_trip_km = ?, km_source = 'technician', km_set_by = ?, km_set_at = ?,
                   km_method = NULL, km_error = NULL, km_attempts = 0, km_next_attempt_at = NULL WHERE id = ? AND business_id = :business`,
              )
              .bind(km, c.var.user.id, now, visit.id),
          ]
        : []),
      db
        .prepare("INSERT INTO visit_stamp (id, visit_id, status, at, lat, lng, accuracy_meters) VALUES (?, ?, 'Done', ?, ?, ?, ?)")
        .bind(crypto.randomUUID(), visit.id, now, loc?.lat ?? null, loc?.lng ?? null, loc?.accuracy ?? null),
    ]);
    const slot = `${describeSlot(visit.date, visit.start_time)} Visit`;
    await recordJobNote(c as unknown as Ctx, visit.job_id, "visit", `${visit.technician_name} finished the Visit (${slot})`);
    if (typeof km === "number") await recordJobNote(c as unknown as Ctx, visit.job_id, "visit", `${visit.technician_name} entered travel km: ${km.toFixed(1)} km (${slot})`);
    // The form can't say "nobody home" or "taken to the workshop" yet (#47).
    await applyJobEvent(c as unknown as Ctx, visit.job_id, { type: "visitSaved", result: needed.length > 0 ? "Parts needed" : "Finished" });
    return c.json(await statusState(db, visit.id, "Done", now));
  });

  r.post("/visits/:id/photos", async (c) => {
    const db = c.var.db;
    const visit = await ownVisit(db, c.req.param("id"), c.var.user.id);
    if (!visit) return c.json({ error: "not_found" }, 404);
    if (visit.status !== "On site") return c.json({ error: "transition_not_allowed" }, 400);

    const declared = (c.req.header("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    if (!["image/jpeg", "image/png", "image/webp"].includes(declared)) return c.json({ error: "unsupported_image" }, 415);
    if (Number(c.req.header("content-length") ?? 0) > MAX_PHOTO_BYTES) return c.json({ error: "photo_too_large" }, 413);
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    if (bytes.byteLength > MAX_PHOTO_BYTES) return c.json({ error: "photo_too_large" }, 413);
    if (sniffImage(bytes) !== declared) return c.json({ error: "unsupported_image" }, 415);

    const count = await db.prepare("SELECT COUNT(*) AS n FROM visit_photo WHERE visit_id = ? AND business_id = :business").bind(visit.id).first<{ n: number }>();
    if ((count?.n ?? 0) >= MAX_PHOTOS_PER_VISIT) return c.json({ error: "too_many_photos" }, 400);

    const id = crypto.randomUUID();
    const key = `visits/${visit.id}/${id}`;
    await c.env.PHOTOS.put(key, bytes, { httpMetadata: { contentType: declared } });
    await db
      .prepare("INSERT INTO visit_photo (id, business_id, visit_id, r2_key, content_type, size_bytes, uploaded_by, created_at) VALUES (?, :business, ?, ?, ?, ?, ?, ?)")
      .bind(id, visit.id, key, declared, bytes.byteLength, c.var.user.id, c.var.deps.clock.now())
      .run();
    return c.json({ id }, 201);
  });

  r.delete("/visits/:id/photos/:photoId", async (c) => {
    const db = c.var.db;
    const visit = await ownVisit(db, c.req.param("id"), c.var.user.id);
    if (!visit) return c.json({ error: "not_found" }, 404);
    if (visit.status === "Done") return c.json({ error: "visit_not_editable" }, 400);
    const photo = await db.prepare("SELECT id, r2_key FROM visit_photo WHERE id = ? AND visit_id = ? AND business_id = :business").bind(c.req.param("photoId"), visit.id).first<{ id: string; r2_key: string }>();
    if (!photo) return c.json({ error: "not_found" }, 404);
    await db.prepare("DELETE FROM visit_photo WHERE id = ? AND business_id = :business").bind(photo.id).run();
    await c.env.PHOTOS.delete(photo.r2_key);
    return c.json({ ok: true });
  });

  r.post("/visits/:id/position", async (c) => {
    const db = c.var.db;
    const visit = await ownVisit(db, c.req.param("id"), c.var.user.id);
    if (!visit) return c.json({ error: "not_found" }, 404);
    if (visit.status !== "On my way") return c.json({ error: "not_on_the_way" }, 400);
    let loc;
    try {
      loc = parseLocation(await c.req.json().catch(() => null));
    } catch (e) {
      if (e instanceof Invalid) return c.json({ error: e.message }, 400);
      throw e;
    }
    if (!loc) return c.json({ error: "invalid_location" }, 400);
    await savePosition(db, visit.id, loc, c.var.deps.clock.now()).run();
    return c.json({ ok: true });
  });

  r.post("/visits/:id/undo", async (c) => {
    const db = c.var.db;
    const visit = await ownVisit(db, c.req.param("id"), c.var.user.id);
    if (!visit) return c.json({ error: "not_found" }, 404);
    const now = c.var.deps.clock.now();
    const last = ((await stampsFor(db, [visit.id])).get(visit.id) ?? []).at(-1);
    if (!last || visit.status === "Done") return c.json({ error: "nothing_to_undo" }, 400);
    if (now - last.at > UNDO_WINDOW_MS) return c.json({ error: "undo_window_passed" }, 400);

    const back = PREVIOUS[visit.status] ?? "Scheduled";
    await db.batch([
      db.prepare("DELETE FROM visit_stamp WHERE visit_id = ? AND at = ? AND status = ?").bind(visit.id, last.at, last.status),
      db.prepare("UPDATE visit SET status = ? WHERE id = ? AND business_id = :business").bind(back, visit.id),
      db.prepare("DELETE FROM visit_position WHERE visit_id = ?").bind(visit.id),
    ]);
    await recordJobNote(c as unknown as Ctx, visit.job_id, "visit", `${visit.technician_name} undid a tap: back to ${back} (${describeSlot(visit.date, visit.start_time)} Visit)`);
    return c.json(await statusState(db, visit.id, back, now));
  });

  r.get("/visits/:id", async (c) => {
    const db = c.var.db;
    const v = await db
      .prepare(
        `SELECT v.id, v.job_id, v.date, v.start_time, v.duration_minutes, v.status,
                v.round_trip_km, v.km_source, EXISTS (SELECT 1 FROM job_bigin WHERE job_id = v.job_id AND here_at IS NULL) AS from_bigin,
                j.number, j.customer_id, j.service_line, j.service_suburb, j.appliance_type, j.brand, j.model,
                j.serial_number, j.purchase_date, j.reported_fault, j.fault_category, cu.name AS customer_name
         FROM visit v JOIN job j ON j.id = v.job_id JOIN contact cu ON cu.id = j.customer_id
         WHERE v.id = ? AND v.technician_id = ? AND v.business_id = :business`,
      )
      .bind(c.req.param("id"), c.var.user.id)
      .first<Record<string, any>>();
    if (!v) return c.json({ error: "not_found" }, 404);

    const [phones, past] = await db.batch([
      db.prepare("SELECT COALESCE(e164, as_typed) AS phone FROM contact_phone WHERE contact_id = ? ORDER BY position").bind(v.customer_id),
      db
        .prepare(
          `SELECT v.id, v.date, v.start_time, v.status, ${TECHNICIAN_NAME} AS technician_name
           FROM visit v JOIN app_user u ON u.id = v.technician_id
           WHERE v.job_id = ? AND v.id != ? AND v.business_id = :business ORDER BY v.date, v.start_time`,
        )
        .bind(v.job_id, v.id),
    ]);

    const state = await statusState(db, v.id, v.status, c.var.deps.clock.now());
    const history = await closeOutsFor(db, (past!.results as { id: string }[]).map((p) => p.id));
    return c.json({
      id: v.id,
      date: v.date,
      startTime: v.start_time || null,
      durationMinutes: v.duration_minutes,
      status: v.status,
      // Until the switch, what happens on a copied Visit is written in Bigin (ADR 0016).
      fromBigin: v.from_bigin === 1,
      nextStatus: v.from_bigin === 1 ? null : state.nextStatus,
      canUndo: state.canUndo,
      jobNumber: v.number,
      customer: { name: v.customer_name, phones: (phones!.results as { phone: string }[]).map((p) => p.phone) },
      address: { line: v.service_line, suburb: v.service_suburb },
      appliance: { type: v.appliance_type, brand: v.brand, model: v.model, serialNumber: v.serial_number, purchaseDate: v.purchase_date },
      reportedFault: v.reported_fault,
      faultCategory: v.fault_category,
      // Just the figure and where it came from, so the Technician can correct it at close-out.
      travel: { roundTripKm: v.round_trip_km, source: v.km_source },
      pastVisits: (past!.results as { id: string; date: string; start_time: string; status: string; technician_name: string }[]).map((p) => ({
        id: p.id,
        date: p.date,
        startTime: p.start_time || null,
        status: p.status,
        technicianName: p.technician_name,
        ...(history.get(p.id) ?? { workNotes: null, partsUsed: [], partsNeeded: [], photos: [] }),
      })),
    });
  });

  return r;
}

/** Today's date in Cape Town (UTC+2, no daylight saving). */
export function capeTownDate(nowMs: number): string {
  return new Date(nowMs + 2 * 3_600_000).toISOString().slice(0, 10);
}
