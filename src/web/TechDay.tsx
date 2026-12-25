import { useEffect, useState } from "react";
import { FEATURES } from "../domain/features";
import { km, parseKmInput } from "./Travel";
import { api, ApiError } from "./api";
import { ItemSearch } from "./ItemSearch";
import { dayLabel, todayInCapeTown } from "./Schedule";

interface DayVisit {
  id: string;
  startTime: string;
  durationMinutes: number;
  status: string;
  jobNumber: number;
  customerName: string;
  suburb: string;
  applianceType: string;
  reportedFault: string;
}
interface VisitDetail {
  id: string;
  date: string;
  startTime: string;
  durationMinutes: number;
  status: string;
  nextStatus: string | null;
  canUndo: boolean;
  jobNumber: number;
  customer: { name: string; phones: string[] };
  address: { line: string; suburb: string };
  appliance: { type: string; brand: string | null; model: string | null; serialNumber: string | null; purchaseDate: string | null };
  reportedFault: string;
  faultCategory: string | null;
  travel: { roundTripKm: number | null; source: "calculated" | "office" | "technician" | null };
  pastVisits: {
    id: string;
    date: string;
    startTime: string;
    status: string;
    technicianName: string;
    workNotes: string | null;
    partsUsed: Part[];
    partsNeeded: Part[];
    photos: { id: string }[];
  }[];
}
interface Part {
  partNumber: string;
  description: string;
  quantity: number;
  /** Set when picked from the Zoho Books item list. */
  itemId?: string;
}

const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const endTime = (start: string, mins: number) => {
  const m = Number(start.slice(0, 2)) * 60 + Number(start.slice(3)) + mins;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};
const displayPhone = (e164: string) => {
  const n = `0${e164.slice(3)}`;
  return `${n.slice(0, 3)} ${n.slice(3, 6)} ${n.slice(6)}`;
};

/**
 * While a Visit is "On my way" and the app is open, sends the phone's position to the office every 45 seconds.
 * Stops by itself when the Visit moves on. Nothing is sent at any other time.
 */
function usePositionReporter(visitId: string | null) {
  useEffect(() => {
    if (!visitId) return;
    let stopped = false;
    const send = async () => {
      if (document.visibilityState !== "visible") return;
      const loc = await currentLocation(0); // always a fresh fix, never a cached one
      if (stopped || !loc) return;
      api("POST", `/my/visits/${visitId}/position`, loc).catch(() => {});
    };
    const t = setInterval(send, 45_000);
    return () => {
      stopped = true;
      clearInterval(t);
    };
  }, [visitId]);
}

export function TechDay() {
  const [date, setDate] = useState(todayInCapeTown());
  const [visits, setVisits] = useState<DayVisit[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [onTheWay, setOnTheWay] = useState<string | null>(null);
  usePositionReporter(FEATURES.liveMap ? onTheWay : null);

  useEffect(() => {
    if (open) return;
    setVisits(null);
    setFailed(false);
    api<DayVisit[]>("GET", `/my/visits?date=${date}`)
      .then((v) => {
        setVisits(v);
        // Picks up a Visit already on the way when the app is reopened.
        if (date === todayInCapeTown()) setOnTheWay(v.find((x) => x.status === "On my way")?.id ?? null);
      })
      .catch(() => setFailed(true));
  }, [date, open]);

  if (open)
    return (
      <VisitDetailView
        id={open}
        onBack={() => setOpen(null)}
        onStatus={(id, status) => setOnTheWay((cur) => (status === "On my way" ? id : cur === id ? null : cur))}
      />
    );

  const next = visits?.find((v) => v.status !== "Done");
  return (
    <section className="stack">
      <div className="segmented">
        <button className="secondary" aria-label="Previous day" onClick={() => setDate(addDays(date, -1))}>‹</button>
        <button className="secondary" onClick={() => setDate(todayInCapeTown())}>{date === todayInCapeTown() ? "Today" : "Back to today"}</button>
        <button className="secondary" aria-label="Next day" onClick={() => setDate(addDays(date, 1))}>›</button>
      </div>
      <h2>{dayLabel(date)}</h2>
      {failed ? (
        <p className="error">Can't load your Visits. Check your connection.</p>
      ) : visits === null ? (
        <p className="muted">Loading…</p>
      ) : visits.length === 0 ? (
        <p className="muted">No Visits {date === todayInCapeTown() ? "today" : "on this day"}.</p>
      ) : (
        <ul className="list">
          {visits.map((v) => (
            <li key={v.id} className={`clickable big${v === next ? " next" : ""}${v.status === "Done" ? " done" : ""}`} onClick={() => setOpen(v.id)}>
              <div>
                {v === next && <span className="tag">Next</span>}
                {v.status !== "Scheduled" && <span className="tag">{v.status}</span>}
                <strong>{v.startTime}–{endTime(v.startTime, v.durationMinutes)}</strong> {v.customerName}
                <div className="muted small">{v.suburb} · {v.applianceType}</div>
                <div className="small">{v.reportedFault}</div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const NOTICE_KEY = "hh_location_notice_seen";
const noticeSeen = () => {
  try {
    return localStorage.getItem(NOTICE_KEY) === "1";
  } catch {
    return false;
  }
};

/** The phone's location at this moment, or null if denied, unavailable or too slow. Never asks the phone while the live map is off. */
function currentLocation(maximumAge = 15000): Promise<{ lat: number; lng: number; accuracyMeters: number } | null> {
  return new Promise((resolve) => {
    if (!FEATURES.liveMap || !("geolocation" in navigator)) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, accuracyMeters: p.coords.accuracy }),
      () => resolve(null),
      { enableHighAccuracy: true, timeout: 8000, maximumAge },
    );
  });
}

const BUTTON_LABEL: Record<string, string> = { "On my way": "On my way", "On site": "I'm on site", Done: "Done" };

function StatusButtons({ v, onChange, onFinish }: { v: VisitDetail; onChange: (patch: Partial<VisitDetail>) => void; onFinish: () => void }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [seen, setSeen] = useState(noticeSeen());

  async function tap() {
    if (!v.nextStatus || v.nextStatus === "Done") return;
    setBusy(true);
    setMessage(null);
    try {
      const location = await currentLocation();
      const res = await api<{ status: string; nextStatus: string | null; canUndo: boolean }>("POST", `/my/visits/${v.id}/status`, { to: v.nextStatus, location });
      onChange(res);
      if (FEATURES.liveMap && !location) setMessage("Saved without your location (location is off or unavailable).");
    } catch {
      setMessage("Couldn't save. Check your connection and tap again.");
    } finally {
      setBusy(false);
    }
  }

  async function undo() {
    setBusy(true);
    setMessage(null);
    try {
      onChange(await api<{ status: string; nextStatus: string | null; canUndo: boolean }>("POST", `/my/visits/${v.id}/undo`));
    } catch (err) {
      setMessage(err instanceof ApiError && err.code === "undo_window_passed" ? "Too late to undo. Ask the office to correct it." : "Couldn't undo.");
      onChange({ canUndo: false });
    } finally {
      setBusy(false);
    }
  }

  if (FEATURES.liveMap && !seen) {
    return (
      <div className="card stack">
        <h3>Before you start</h3>
        <p>
          When you tap <strong>On my way</strong>, <strong>I'm on site</strong> or <strong>Done</strong>, the app records the time and your phone's location.
          While you're on the way, the office can see where you are, so they can tell the customer your arrival time. Nothing is recorded at any other time.
        </p>
        <button
          onClick={() => {
            try {
              localStorage.setItem(NOTICE_KEY, "1");
            } catch {}
            setSeen(true);
          }}
        >
          Got it
        </button>
      </div>
    );
  }

  return (
    <div className="stack">
      {v.nextStatus === "Done" ? (
        <button className="big-button" onClick={onFinish}>Finish Visit</button>
      ) : v.nextStatus ? (
        <button className="big-button" disabled={busy} onClick={tap}>
          {busy ? "Saving…" : BUTTON_LABEL[v.nextStatus]}
        </button>
      ) : (
        <p className="tag-line">Visit finished ✔</p>
      )}
      {v.canUndo && (
        <button className="link" disabled={busy} onClick={undo}>Tapped by mistake? Undo</button>
      )}
      {FEATURES.liveMap && v.status === "On my way" && <p className="muted small">📍 Sharing your location with the office until you tap "I'm on site".</p>}
      {message && <p className="muted small" role="status">{message}</p>}
    </div>
  );
}

function VisitDetailView({ id, onBack, onStatus }: { id: string; onBack: () => void; onStatus: (id: string, status: string) => void }) {
  const [v, setV] = useState<VisitDetail | null>(null);
  const [failed, setFailed] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const load = () => api<VisitDetail>("GET", `/my/visits/${id}`).then(setV).catch(() => setFailed(true));
  useEffect(() => {
    load();
  }, [id]);
  // The undo button disappears by itself once the 2-minute window has passed.
  useEffect(() => {
    if (!v?.canUndo) return;
    const t = setTimeout(() => setV((x) => (x ? { ...x, canUndo: false } : x)), 2 * 60_000);
    return () => clearTimeout(t);
  }, [v?.canUndo, v?.status]);

  if (failed) return <section className="stack"><button className="link back" onClick={onBack}>← My day</button><p className="error">Can't load this Visit.</p></section>;
  if (!v) return <p className="muted">Loading…</p>;
  if (finishing)
    return (
      <CloseOutForm
        visit={v}
        onCancel={() => setFinishing(false)}
        onDone={() => {
          setFinishing(false);
          load();
        }}
      />
    );

  const a = v.appliance;
  const address = [v.address.line, v.address.suburb].filter(Boolean).join(", ");
  return (
    <section className="stack">
      <button className="link back" onClick={onBack}>← My day</button>
      <div className="card stack">
        <h2>{v.startTime}–{endTime(v.startTime, v.durationMinutes)} · Job {v.jobNumber}</h2>
        <p className="muted small">{dayLabel(v.date)} · {v.status}</p>
        <StatusButtons
          v={v}
          onChange={(patch) => {
            setV({ ...v, ...patch });
            if (patch.status) onStatus(v.id, patch.status);
          }}
          onFinish={() => setFinishing(true)}
        />
        <p><strong>{v.customer.name}</strong></p>
        {v.customer.phones.map((p) => (
          <a key={p} className="action-link" href={`tel:${p}`}>📞 {displayPhone(p)}</a>
        ))}
        <a className="action-link" href={`https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(address)}`} target="_blank" rel="noreferrer">
          📍 {address}
        </a>
      </div>
      <div className="card stack">
        <p>
          <strong>{a.type}</strong>
          {a.brand ? ` · ${a.brand}` : ""}
          {a.model ? ` · ${a.model}` : ""}
        </p>
        {a.serialNumber && <p className="small">S/N {a.serialNumber}{a.purchaseDate ? ` · bought ${a.purchaseDate}` : ""}</p>}
        <p>{v.reportedFault}</p>
        {v.faultCategory && <p className="muted small">Category: {v.faultCategory}</p>}
      </div>
      <h3>Earlier Visits on this Job</h3>
      {v.pastVisits.length === 0 ? (
        <p className="muted">None yet.</p>
      ) : (
        <ul className="list">
          {v.pastVisits.map((p) => (
            <li key={p.id}>
              <div>
                <strong>{dayLabel(p.date)} {p.startTime}</strong>
                <div className="muted small">{p.technicianName} · {p.status}</div>
                {p.workNotes && <p className="notes">{p.workNotes}</p>}
                {p.partsUsed.length > 0 && <div className="small">Fitted: {p.partsUsed.map(partText).join("; ")}</div>}
                {p.partsNeeded.length > 0 && <div className="small">Still needed: {p.partsNeeded.map(partText).join("; ")}</div>}
                {p.photos.length > 0 && <Thumbs ids={p.photos.map((x) => x.id)} />}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const partText = (p: Part) => `${p.quantity} × ${p.partNumber} ${p.description}`;

function Thumbs({ ids, onRemove }: { ids: string[]; onRemove?: (id: string) => void }) {
  return (
    <div className="thumbs">
      {ids.map((id) => (
        <div key={id} className="thumb">
          <a href={`/api/photos/${id}`} target="_blank" rel="noreferrer">
            <img src={`/api/photos/${id}`} alt="Visit photo" loading="lazy" />
          </a>
          {onRemove && <button type="button" aria-label="Remove photo" onClick={() => onRemove(id)}>×</button>}
        </div>
      ))}
    </div>
  );
}

/** Shrinks a phone photo to at most 1600 px on the long side, as JPEG, before upload. */
async function compress(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("compress failed"))), "image/jpeg", 0.8));
}

const emptyPart = (): Part => ({ partNumber: "", description: "", quantity: 1 });

function PartRows({ label, parts, onChange }: { label: string; parts: Part[]; onChange: (p: Part[]) => void }) {
  return (
    <fieldset className="stack">
      <legend>{label}</legend>
      {parts.map((p, i) =>
        p.itemId ? (
          <div key={i} className="part-row picked">
            <span className="part-picked">
              <strong>{p.partNumber}</strong> {p.description !== p.partNumber && p.description}
            </span>
            <input aria-label="Quantity" type="number" inputMode="numeric" min={1} value={p.quantity} onChange={(e) => onChange(parts.map((x, j) => (j === i ? { ...x, quantity: Number(e.target.value) } : x)))} />
            <button type="button" className="secondary" aria-label="Remove part" onClick={() => onChange(parts.filter((_, j) => j !== i))}>×</button>
          </div>
        ) : (
        <div key={i} className="part-row">
          <input aria-label="Part number" placeholder="Part no." value={p.partNumber} onChange={(e) => onChange(parts.map((x, j) => (j === i ? { ...x, partNumber: e.target.value } : x)))} />
          <input aria-label="Description" placeholder="Description" value={p.description} onChange={(e) => onChange(parts.map((x, j) => (j === i ? { ...x, description: e.target.value } : x)))} />
          <input aria-label="Quantity" type="number" inputMode="numeric" min={1} value={p.quantity} onChange={(e) => onChange(parts.map((x, j) => (j === i ? { ...x, quantity: Number(e.target.value) } : x)))} />
          <button type="button" className="secondary" aria-label="Remove part" onClick={() => onChange(parts.filter((_, j) => j !== i))}>×</button>
        </div>
        ),
      )}
      {FEATURES.itemSearch && (
        <ItemSearch onPick={(item) => onChange([...parts, { itemId: item.itemId, partNumber: item.partNumber, description: item.description, quantity: 1 }])} />
      )}
      <button type="button" className="link" onClick={() => onChange([...parts, emptyPart()])}>{FEATURES.itemSearch ? "+ Type a part" : "+ Add a part"}</button>
    </fieldset>
  );
}

const CLOSE_ERRORS: Record<string, string> = {
  work_notes_required: "Write what you did (a line is enough).",
  invalid_part: "Each part needs a part number, a description and a quantity of 1 or more.",
  unknown_fault_category: "Choose a fault category from the list.",
  invalid_km: "Travel km must be a number from 0 to 2 000.",
};

function CloseOutForm({ visit, onCancel, onDone }: { visit: VisitDetail; onCancel: () => void; onDone: () => void }) {
  const [notes, setNotes] = useState("");
  const [category, setCategory] = useState(visit.faultCategory ?? "");
  const [categories, setCategories] = useState<string[]>([]);
  const [used, setUsed] = useState<Part[]>([]);
  const [needed, setNeeded] = useState<Part[]>([]);
  const [photos, setPhotos] = useState<string[]>([]);
  const [uploading, setUploading] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Blank means "keep the km the app worked out"; a figure replaces it and is recorded as the Technician's.
  const [kmOverride, setKmOverride] = useState("");

  useEffect(() => {
    api<string[]>("GET", "/my/fault-categories").then(setCategories);
  }, []);

  async function addPhotos(files: FileList | null) {
    if (!files) return;
    setError(null);
    for (const file of Array.from(files)) {
      setUploading((n) => n + 1);
      try {
        const blob = await compress(file);
        const res = await fetch(`/api/my/visits/${visit.id}/photos`, { method: "POST", credentials: "same-origin", headers: { "content-type": "image/jpeg" }, body: blob });
        if (!res.ok) throw new Error(String(res.status));
        const { id } = (await res.json()) as { id: string };
        setPhotos((p) => [...p, id]);
      } catch {
        setError("A photo didn't upload. Check your connection and try again.");
      } finally {
        setUploading((n) => n - 1);
      }
    }
  }

  async function removePhoto(id: string) {
    await api("DELETE", `/my/visits/${visit.id}/photos/${id}`).catch(() => {});
    setPhotos((p) => p.filter((x) => x !== id));
  }

  async function save() {
    setError(null);
    const roundTripKm = kmOverride.trim() ? parseKmInput(kmOverride) : undefined;
    if (roundTripKm !== undefined && (!Number.isFinite(roundTripKm) || roundTripKm < 0 || roundTripKm > 2000)) return setError(CLOSE_ERRORS.invalid_km!);
    setBusy(true);
    try {
      const location = await currentLocation();
      await api("POST", `/my/visits/${visit.id}/close-out`, {
        workNotes: notes,
        faultCategory: category || null,
        partsUsed: used.filter((p) => p.partNumber || p.description),
        partsNeeded: needed.filter((p) => p.partNumber || p.description),
        location,
        roundTripKm,
      });
      onDone();
    } catch (err) {
      setError((err instanceof ApiError && CLOSE_ERRORS[err.code]) || "Couldn't save. Check your connection and tap Finish again. Nothing you typed is lost.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="stack">
      <button className="link back" onClick={onCancel}>← Back to Visit</button>
      <h2>Finish Visit · Job {visit.jobNumber}</h2>
      <label>
        What did you do?
        <textarea rows={4} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. Replaced thermocouple, tested OK" />
      </label>
      <label>
        Fault category
        <select value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="">—</option>
          {categories.map((c) => <option key={c}>{c}</option>)}
        </select>
      </label>
      <div className="stack">
        <strong>Photos</strong>
        <Thumbs ids={photos} onRemove={removePhoto} />
        <label className="photo-button">
          {uploading > 0 ? `Uploading ${uploading}…` : "📷 Take or add photos"}
          <input type="file" accept="image/*" capture="environment" multiple hidden onChange={(e) => { addPhotos(e.target.files); e.target.value = ""; }} />
        </label>
      </div>
      <PartRows label="Parts fitted" parts={used} onChange={setUsed} />
      <PartRows label="Parts still needed to finish the repair" parts={needed} onChange={setNeeded} />
      {FEATURES.travelKm && (
        <label>
          Travel km (round trip)
          <input inputMode="decimal" value={kmOverride} onChange={(e) => setKmOverride(e.target.value)} placeholder={visit.travel.roundTripKm !== null ? String(visit.travel.roundTripKm) : "e.g. 34"} />
          <span className="muted small">
            {visit.travel.roundTripKm !== null
              ? `${km(visit.travel.roundTripKm)} ${visit.travel.source === "calculated" ? "worked out by the app" : "entered by hand"}. Only fill this in if you drove a different distance.`
              : "The app couldn't work out the km for this Visit. Enter the round trip if you know it."}
          </span>
        </label>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      <button className="big-button" disabled={busy || uploading > 0} onClick={save}>{busy ? "Saving…" : "Save and finish"}</button>
    </section>
  );
}
