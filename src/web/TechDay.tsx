import { useEffect, useState } from "react";
import { FEATURES } from "../domain/features";
import { km, parseKmInput } from "./Travel";
import { jobRef } from "../domain/job-number";
import { PhoneLine } from "./Contacts";
import { api } from "./api";
import { ItemSearch } from "./ItemSearch";
import { Link, navigate, setQuery, useAddress } from "./router";
import { dayLabel, times, todayInCapeTown } from "./Schedule";
import { applianceName, ErrorText, explain, Page, Pill, PrivateNumberNote, say, StatusPill, useLoad } from "./ui";

interface DayVisit {
  id: string;
  /** Null: it came from Bigin, which has a day and no time. */
  startTime: string | null;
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
  startTime: string | null;
  durationMinutes: number;
  status: string;
  /** The visit is still written up in Bigin. */
  fromBigin: boolean;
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
    startTime: string | null;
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

/** A technician's own visits on one day, at /my-day?day=2026-12-28. */
export function MyDay() {
  const today = todayInCapeTown();
  const asked = useAddress().query.get("day") ?? "";
  const date = /^\d{4}-\d{2}-\d{2}$/.test(asked) && !Number.isNaN(Date.parse(asked)) ? asked : today;
  const { data: visits, waiting } = useLoad<DayVisit[]>(`/my/visits?date=${date}`, "Couldn't load your visits.");
  const go = (day: string) => setQuery({ day: day === today ? null : day });
  // Picks up a visit already on the way when the app is reopened.
  usePositionReporter(FEATURES.liveMap && date === today ? (visits?.find((v) => v.status === "On my way")?.id ?? null) : null);

  const next = visits?.find((v) => v.status !== "Done");
  return (
    <Page title="My day" sub={dayLabel(date)}>
      <div className="chips">
        <button aria-label="The day before" onClick={() => go(addDays(date, -1))}>‹</button>
        <button aria-pressed={date === today} onClick={() => go(today)}>Today</button>
        <button aria-label="The day after" onClick={() => go(addDays(date, 1))}>›</button>
      </div>
      {!visits ? (
        waiting
      ) : visits.length === 0 ? (
        <p className="muted">No visits {date === today ? "today" : "on this day"}.</p>
      ) : (
        <ul className="list">
          {visits.map((v) => (
            <li key={v.id} className={v.status === "Done" ? "done" : ""}>
              <Link className="item" to={`/visits/${v.id}`}>
                <strong>{[v.startTime, v.customerName].filter(Boolean).join(" ")}</strong>
                <span className="pills">
                  {v === next && <Pill tone="main">Next</Pill>}
                  {v.status !== "Scheduled" && <Pill tone={v.status === "Done" ? "good" : "warn"}>{v.status}</Pill>}
                </span>
                <span>{[v.applianceType, v.suburb].filter(Boolean).join(", ")}</span>
                <span className="muted small">{v.reportedFault}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Page>
  );
}

interface MyJob {
  number: number;
  status: string;
  applianceType: string;
  brand: string | null;
  suburb: string;
  customerName: string;
  lastVisit: { id: string; date: string };
}

/** The jobs a technician has a visit on, at /my-jobs. Each opens at the last of those visits. */
export function MyJobs() {
  const { data: jobs, waiting } = useLoad<MyJob[]>("/my/jobs", "Couldn't load your jobs.");
  return (
    <Page title="My jobs" sub="The jobs you have a visit on">
      {!jobs ? (
        waiting
      ) : jobs.length === 0 ? (
        <p className="muted">No jobs yet.</p>
      ) : (
        <ul className="list">
          {jobs.map((j) => (
            <li key={j.number}>
              <Link className="item" to={`/visits/${j.lastVisit.id}`}>
                <strong>{jobRef(j.number)} {j.customerName}</strong>
                <span className="pills"><StatusPill status={j.status} /></span>
                <span>{[applianceName({ brand: j.brand, type: j.applianceType }), j.suburb].filter(Boolean).join(", ")}</span>
                <span className="muted small">Your last visit: {dayLabel(j.lastVisit.date)}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Page>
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

function StatusButtons({ v, onChange }: { v: VisitDetail; onChange: (patch: Partial<VisitDetail>) => void }) {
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
    } catch (err) {
      setMessage(explain(err, "Couldn't save."));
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
      setMessage(explain(err, "Couldn't undo.", { undo_window_passed: "Too late to undo. Ask the office to correct it." }));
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
        <Link className="button big-button" to={`/visits/${v.id}/finish`}>Finish the visit</Link>
      ) : v.nextStatus ? (
        <button className="big-button" disabled={busy} onClick={tap}>
          {busy ? "Saving…" : BUTTON_LABEL[v.nextStatus]}
        </button>
      ) : (
        <p className="note good">The visit is finished.</p>
      )}
      {v.canUndo && (
        <button className="link" disabled={busy} onClick={undo}>Tapped by mistake? Undo</button>
      )}
      {FEATURES.liveMap && v.status === "On my way" && <p className="muted small">Sharing your location with the office until you tap "I'm on site".</p>}
      <ErrorText>{message}</ErrorText>
    </div>
  );
}

/** One of the technician's own visits, at /visits/:id, and its report at /visits/:id/finish. */
export function VisitView({ id, finishing = false }: { id: string; finishing?: boolean }) {
  const { data: v, setData: setV, waiting } = useLoad<VisitDetail>(`/my/visits/${id}`, "Couldn't open this visit.");
  usePositionReporter(FEATURES.liveMap && v?.status === "On my way" ? v.id : null);
  // The undo button disappears by itself once the 2-minute window has passed.
  useEffect(() => {
    if (!v?.canUndo) return;
    const t = setTimeout(() => setV({ ...v, canUndo: false }), 2 * 60_000);
    return () => clearTimeout(t);
  }, [v]);

  const back = { to: "/my-day", label: "My day" };
  if (!v) return <Page title="Visit" back={back}>{waiting}</Page>;
  if (finishing && v.nextStatus === "Done") return <CloseOutForm visit={v} />;

  const a = v.appliance;
  const address = [v.address.line, v.address.suburb].filter(Boolean).join(", ");
  return (
    <Page
      title={jobRef(v.jobNumber)}
      sub={`${applianceName(a)}, ${v.customer.name}`}
      back={back}
      pills={<Pill tone={v.status === "Done" ? "good" : v.status === "Scheduled" ? undefined : "warn"}>{v.status}</Pill>}
    >
      <section className="next stack">
        <h2>{[dayLabel(v.date), times(v)].filter(Boolean).join(", ")}</h2>
        {v.fromBigin ? <p className="note">Write this visit up in Bigin for now. It shows here within 30 minutes.</p> : <StatusButtons v={v} onChange={(patch) => setV({ ...v, ...patch })} />}
        <Link className="button secondary" to={`/visits/${v.id}/message`}>{v.status === "Scheduled" || v.status === "On my way" ? "Tell the client you're on the way" : "Message the client"}</Link>
      </section>
      <div className="columns">
        <div>
          <section>
            <h2>Where and who</h2>
            <dl>
              <dt>Address</dt>
              <dd>
                <a className="big-link" href={`https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(address)}`} target="_blank" rel="noreferrer">{address}</a>
              </dd>
              <dt>Phone</dt>
              <dd>{v.customer.phones.length ? v.customer.phones.map((p) => <PhoneLine key={p} phone={p} />) : "No number"}</dd>
            </dl>
          </section>
          <section>
            <h2>The problem</h2>
            <p className="notes">{v.reportedFault}</p>
            {v.faultCategory && <p className="muted small">Fault category: {v.faultCategory}</p>}
          </section>
          <section>
            <h2>Appliance</h2>
            <dl>
              <dt>Type</dt><dd>{a.type}</dd>
              <dt>Make</dt><dd>{a.brand ?? "Not set"}</dd>
              <dt>Model</dt><dd>{a.model ?? "Not set"}</dd>
              <dt>Serial number</dt><dd>{a.serialNumber ?? "Not set"}</dd>
              {a.purchaseDate && <><dt>Bought</dt><dd>{a.purchaseDate}</dd></>}
            </dl>
          </section>
        </div>
        <section>
          <h2>Other visits on this job</h2>
          {v.pastVisits.length === 0 ? (
            <p className="muted">None yet.</p>
          ) : (
            <ul className="list">
              {v.pastVisits.map((p) => (
                <li key={p.id}>
                  <div>
                    <strong>{dayLabel(p.date)}</strong>
                    <div className="muted small">{p.technicianName}, {p.status.toLowerCase()}</div>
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
      </div>
    </Page>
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
          <input aria-label="Part number" placeholder="Part number" value={p.partNumber} onChange={(e) => onChange(parts.map((x, j) => (j === i ? { ...x, partNumber: e.target.value } : x)))} />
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

function CloseOutForm({ visit }: { visit: VisitDetail }) {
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
    api<string[]>("GET", "/my/fault-categories").then(setCategories, () => {});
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
        setError("A photo didn't upload. Check your signal, then add it again.");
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
      say("The visit is saved");
      navigate(`/visits/${visit.id}`, { replace: true });
    } catch (err) {
      setError(explain(err, "Couldn't save the visit. What you typed is still here.", CLOSE_ERRORS));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Page title="Visit report" sub={`${jobRef(visit.jobNumber)}, ${visit.appliance.type}, ${visit.customer.name}`} back={{ to: `/visits/${visit.id}`, label: jobRef(visit.jobNumber) }}>
      <div className="stack form">
      <label>
        What was wrong and what did you do?
        <textarea rows={4} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Say it in your own words" />
      </label>
      <PrivateNumberNote text={notes} />
      <label>
        Fault category
        <select value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="">—</option>
          {categories.map((c) => <option key={c}>{c}</option>)}
        </select>
      </label>
      <div className="stack">
        <h2>Photos</h2>
        <p className="muted small">Photograph the appliance, not the home or the people in it.</p>
        <Thumbs ids={photos} onRemove={removePhoto} />
        <label className="photo-button">
          {uploading > 0 ? `Uploading ${uploading}…` : "Take or add photos"}
          <input type="file" accept="image/*" capture="environment" multiple className="unseen" onChange={(e) => { addPhotos(e.target.files); e.target.value = ""; }} />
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
              : "The app couldn't work out the km for this visit. Enter the round trip if you know it."}
          </span>
        </label>
      )}
      <ErrorText>{error}</ErrorText>
      <button className="big-button" disabled={busy || uploading > 0} onClick={save}>{busy ? "Saving…" : "Save the visit"}</button>
      </div>
    </Page>
  );
}
