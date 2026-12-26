import { Hono } from "hono";
import type { AppContext } from "./app";
import type { BusinessDb } from "./business";
import { selectByIds } from "./by-ids";
import { applyJobEvent, jobIdOf, recordJobNote, type Ctx } from "./jobs";
import { closeOutsFor, InvalidPart, parseParts, type Part } from "./close-out";
import { itemsById } from "./ledger";
import { partsForTechnician } from "./parts";
import { canonicalPicklistValue } from "./picklists";
import { InvalidKm, parseKm } from "./travel";
import { describeDay } from "./visits";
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

async function ownVisit(db: BusinessDb, visitId: string, userId: string) {
  return db
    .prepare(
      `SELECT v.id, v.job_id, v.date, v.status, u.name AS technician_name
       FROM visit v JOIN app_user u ON u.id = v.technician_id WHERE v.id = ? AND v.technician_id = ? AND v.business_id = :business`,
    )
    .bind(visitId, userId)
    .first<{ id: string; job_id: string; date: string; status: string; technician_name: string }>();
}

/** The phone numbers of each Contact, the first one first. */
async function phonesOf(db: BusinessDb, contactIds: string[]) {
  const [rows] = await selectByIds<[{ contact_id: string; phone: string }[]]>(
    db,
    [...new Set(contactIds)],
    "SELECT p.contact_id, COALESCE(p.e164, p.as_typed) AS phone FROM contact_phone p JOIN contact c ON c.id = p.contact_id WHERE p.contact_id IN (:ids) AND c.business_id = :business ORDER BY p.position",
  );
  return (id: string) => rows.filter((p) => p.contact_id === id).map((p) => p.phone);
}

const FROM_BIGIN = "EXISTS (SELECT 1 FROM job_bigin WHERE job_id = j.id AND here_at IS NULL) AS from_bigin";

/**
 * Someone's own work, whatever their role: only the Jobs they have a Visit on, and only what is needed on site (#46).
 * They see the partner's name, because of the release form, and the billing contact's name and number, because "Job finished" can go to
 * them. Prices, the fee, partner and order numbers, suppliers and email addresses are never selected here (POPIA: need-to-know).
 */
export function myRoutes() {
  const r = new Hono<AppContext>();

  /** The Jobs they have a Visit on, newest first, each with the last of those Visits. */
  r.get("/jobs", async (c) => {
    const { results } = await c.var.db
      .prepare(
        `SELECT j.number, j.status, j.appliance_type, j.brand, j.service_suburb, cu.name AS customer_name, pt.name AS partner, v.date
         FROM visit v JOIN job j ON j.id = v.job_id JOIN contact cu ON cu.id = j.customer_id LEFT JOIN partner pt ON pt.id = j.partner_id
         WHERE v.technician_id = ?1 AND v.business_id = :business
           AND v.id = (SELECT o.id FROM visit o WHERE o.job_id = v.job_id AND o.technician_id = ?1 ORDER BY o.date DESC, o.position DESC, o.id LIMIT 1)
         ORDER BY v.date DESC, v.position DESC LIMIT 200`,
      )
      .bind(c.var.user.id)
      .all<{ number: number; status: string; appliance_type: string; brand: string | null; service_suburb: string; customer_name: string; partner: string | null; date: string }>();
    return c.json(
      results.map((j) => ({
        number: j.number,
        status: j.status,
        appliance: { type: j.appliance_type, brand: j.brand },
        suburb: j.service_suburb,
        customerName: j.customer_name,
        partner: j.partner,
        lastVisit: j.date,
      })),
    );
  });

  /** One of those Jobs with everything that happened on it, by its number ("AR9010") or its id. Anybody else's Job answers 404. */
  r.get("/jobs/:id", async (c) => {
    const db = c.var.db;
    const me = c.var.user.id;
    const id = await jobIdOf(db, c.req.param("id"));
    const j = await db
      .prepare(
        `SELECT j.id, j.number, j.status, j.service_line, j.service_suburb, j.appliance_type, j.brand, j.model, j.serial_number, j.purchase_date, j.reported_fault,
           j.fault_category, iif(j.status = 'Closed', NULL, j.gate_code) AS gate_code, j.customer_id, cu.name AS customer_name, j.payer_id, pa.name AS payer_name, pt.name AS partner, ${FROM_BIGIN}
         FROM job j JOIN contact cu ON cu.id = j.customer_id JOIN contact pa ON pa.id = j.payer_id LEFT JOIN partner pt ON pt.id = j.partner_id
         WHERE j.id = ? AND j.business_id = :business AND EXISTS (SELECT 1 FROM visit WHERE job_id = j.id AND technician_id = ?)`,
      )
      .bind(id, me)
      .first<Record<string, any>>();
    if (!j) return c.json({ error: "not_found" }, 404);

    const { results: visits } = await db
      .prepare(
        `SELECT v.id, v.date, v.status, v.technician_id, ${TECHNICIAN_NAME} AS technician_name
         FROM visit v JOIN app_user u ON u.id = v.technician_id WHERE v.job_id = ? AND v.business_id = :business ORDER BY v.date DESC, v.position DESC, v.created_at DESC`,
      )
      .bind(j.id)
      .all<{ id: string; date: string; status: string; technician_id: string; technician_name: string }>();
    const [phones, parts, reports] = await Promise.all([phonesOf(db, [j.customer_id, j.payer_id]), partsForTechnician(db, [j.id]), closeOutsFor(db, visits.map((v) => v.id))]);
    return c.json({
      number: j.number,
      status: j.status,
      // Until the switch, what happens on a copied Job is written in Bigin (ADR 0016).
      fromBigin: j.from_bigin === 1,
      customer: { name: j.customer_name, phones: phones(j.customer_id) },
      billing: j.payer_id === j.customer_id ? null : { name: j.payer_name, phones: phones(j.payer_id) },
      partner: j.partner,
      address: { line: j.service_line, suburb: j.service_suburb },
      gateCode: j.gate_code,
      appliance: { type: j.appliance_type, brand: j.brand, model: j.model, serialNumber: j.serial_number, purchaseDate: j.purchase_date },
      reportedFault: j.reported_fault,
      faultCategory: j.fault_category,
      parts: parts.get(j.id),
      visits: visits.map((v) => ({ id: v.id, date: v.date, status: v.status, technicianName: v.technician_name, mine: v.technician_id === me, ...reports.get(v.id)! })),
    });
  });

  /** One day of theirs, in the order the Office set. */
  r.get("/visits", async (c) => {
    const db = c.var.db;
    const date = c.req.query("date") ?? capeTownDate(c.var.deps.clock.now());
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return c.json({ error: "invalid_date" }, 400);
    const { results } = await db
      .prepare(
        `SELECT v.id, v.date, v.status, j.id AS job_id, j.number, j.service_line, j.service_suburb, j.appliance_type, j.brand, j.reported_fault,
           iif(j.status = 'Closed' OR v.status = 'Done', NULL, j.gate_code) AS gate_code, j.customer_id, cu.name AS customer_name, pt.name AS partner, ${FROM_BIGIN},
           EXISTS (SELECT 1 FROM visit d WHERE d.job_id = j.id AND d.status = 'Done' AND d.id != v.id AND (v.status = 'Planned' OR d.date < v.date)) AS is_return
         FROM visit v JOIN job j ON j.id = v.job_id JOIN contact cu ON cu.id = j.customer_id LEFT JOIN partner pt ON pt.id = j.partner_id
         WHERE v.technician_id = ? AND v.date = ? AND v.business_id = :business ORDER BY v.position, v.created_at, v.id`,
      )
      .bind(c.var.user.id, date)
      .all<Record<string, any>>();
    const [phones, parts] = await Promise.all([phonesOf(db, results.map((v) => v.customer_id)), partsForTechnician(db, results.map((v) => v.job_id))]);
    return c.json(
      results.map((v) => ({
        id: v.id,
        date: v.date,
        status: v.status,
        fromBigin: v.from_bigin === 1,
        isReturn: v.is_return === 1,
        jobNumber: v.number,
        customer: { name: v.customer_name, phones: phones(v.customer_id) },
        partner: v.partner,
        address: { line: v.service_line, suburb: v.service_suburb },
        gateCode: v.gate_code,
        appliance: { type: v.appliance_type, brand: v.brand },
        reportedFault: v.reported_fault,
        /** Parts that have arrived for this Job and aren't fitted yet. */
        takeAlong: v.status === "Done" ? [] : parts.get(v.job_id)!.filter((p) => p.state === "Here").map(({ partNumber, description, quantity }) => ({ partNumber, description, quantity })),
      })),
    );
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
    if (visit.status !== "Planned") return c.json({ error: "visit_not_editable" }, 400);

    const b = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    let used, needed;
    let km: number | null | undefined;
    try {
      used = parseParts(b.partsUsed);
      needed = parseParts(b.partsNeeded);
      km = features.travelKm ? parseKm(b.roundTripKm) : undefined;
    } catch (e) {
      if (e instanceof InvalidPart || e instanceof InvalidKm) return c.json({ error: e.message }, 400);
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
      db.prepare("UPDATE visit SET status = 'Done', work_notes = ? WHERE id = ? AND status = 'Planned' AND business_id = :business").bind(workNotes, visit.id),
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
    ]);
    const slot = `${describeDay(visit.date)} Visit`;
    await recordJobNote(c as unknown as Ctx, visit.job_id, "visit", `${visit.technician_name} finished the Visit (${slot})`);
    if (typeof km === "number") await recordJobNote(c as unknown as Ctx, visit.job_id, "visit", `${visit.technician_name} entered travel km: ${km.toFixed(1)} km (${slot})`);
    // The form can't say "nobody home" or "taken to the workshop" yet (#47).
    await applyJobEvent(c as unknown as Ctx, visit.job_id, { type: "visitSaved", result: needed.length > 0 ? "Parts needed" : "Finished" });
    return c.json({ id: visit.id, status: "Done" });
  });

  r.post("/visits/:id/photos", async (c) => {
    const db = c.var.db;
    const visit = await ownVisit(db, c.req.param("id"), c.var.user.id);
    if (!visit) return c.json({ error: "not_found" }, 404);
    if (visit.status !== "Planned") return c.json({ error: "visit_not_editable" }, 400);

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

  /** What the report of one of their Visits starts with. The rest is on the Job. */
  r.get("/visits/:id", async (c) => {
    const v = await c.var.db
      .prepare(
        `SELECT v.id, v.date, v.status, v.round_trip_km, v.km_source, ${FROM_BIGIN}, j.number, j.appliance_type, j.brand, j.fault_category, cu.name AS customer_name
         FROM visit v JOIN job j ON j.id = v.job_id JOIN contact cu ON cu.id = j.customer_id
         WHERE v.id = ? AND v.technician_id = ? AND v.business_id = :business`,
      )
      .bind(c.req.param("id"), c.var.user.id)
      .first<Record<string, any>>();
    if (!v) return c.json({ error: "not_found" }, 404);
    return c.json({
      id: v.id,
      date: v.date,
      status: v.status,
      fromBigin: v.from_bigin === 1,
      jobNumber: v.number,
      customerName: v.customer_name,
      appliance: { type: v.appliance_type, brand: v.brand },
      faultCategory: v.fault_category,
      // Just the figure and where it came from, so the Technician can correct it at close-out.
      travel: { roundTripKm: v.round_trip_km, source: v.km_source },
    });
  });

  return r;
}

/** Today's date in Cape Town (UTC+2, no daylight saving). */
export function capeTownDate(nowMs: number): string {
  return new Date(nowMs + 2 * 3_600_000).toISOString().slice(0, 10);
}
