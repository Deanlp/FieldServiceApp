import { useEffect, useState } from "react";
import { api, ApiError } from "./api";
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
  pastVisits: { id: string; date: string; startTime: string; status: string; technicianName: string }[];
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

export function TechDay() {
  const [date, setDate] = useState(todayInCapeTown());
  const [visits, setVisits] = useState<DayVisit[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (open) return;
    setVisits(null);
    setFailed(false);
    api<DayVisit[]>("GET", `/my/visits?date=${date}`).then(setVisits).catch(() => setFailed(true));
  }, [date, open]);

  if (open) return <VisitDetailView id={open} onBack={() => setOpen(null)} />;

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

/** The phone's location at this moment, or null if denied, unavailable or too slow. Only ever called on a tap. */
function currentLocation(): Promise<{ lat: number; lng: number; accuracyMeters: number } | null> {
  return new Promise((resolve) => {
    if (!("geolocation" in navigator)) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, accuracyMeters: p.coords.accuracy }),
      () => resolve(null),
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 15000 },
    );
  });
}

const BUTTON_LABEL: Record<string, string> = { "On my way": "On my way", "On site": "I'm on site", Done: "Done" };

function StatusButtons({ v, onChange }: { v: VisitDetail; onChange: (patch: Partial<VisitDetail>) => void }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [seen, setSeen] = useState(noticeSeen());

  async function tap() {
    if (!v.nextStatus) return;
    setBusy(true);
    setMessage(null);
    try {
      const location = await currentLocation();
      const res = await api<{ status: string; nextStatus: string | null; canUndo: boolean }>("POST", `/my/visits/${v.id}/status`, { to: v.nextStatus, location });
      onChange(res);
      if (!location) setMessage("Saved without your location (location is off or unavailable).");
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

  if (!seen) {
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
      {v.nextStatus ? (
        <button className="big-button" disabled={busy} onClick={tap}>
          {busy ? "Saving…" : BUTTON_LABEL[v.nextStatus]}
        </button>
      ) : (
        <p className="tag-line">Visit finished ✔</p>
      )}
      {v.canUndo && (
        <button className="link" disabled={busy} onClick={undo}>Tapped by mistake? Undo</button>
      )}
      {message && <p className="muted small" role="status">{message}</p>}
    </div>
  );
}

function VisitDetailView({ id, onBack }: { id: string; onBack: () => void }) {
  const [v, setV] = useState<VisitDetail | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    api<VisitDetail>("GET", `/my/visits/${id}`).then(setV).catch(() => setFailed(true));
  }, [id]);
  // The undo button disappears by itself once the 2-minute window has passed.
  useEffect(() => {
    if (!v?.canUndo) return;
    const t = setTimeout(() => setV((x) => (x ? { ...x, canUndo: false } : x)), 2 * 60_000);
    return () => clearTimeout(t);
  }, [v?.canUndo, v?.status]);

  if (failed) return <section className="stack"><button className="link back" onClick={onBack}>← My day</button><p className="error">Can't load this Visit.</p></section>;
  if (!v) return <p className="muted">Loading…</p>;

  const a = v.appliance;
  const address = [v.address.line, v.address.suburb].filter(Boolean).join(", ");
  return (
    <section className="stack">
      <button className="link back" onClick={onBack}>← My day</button>
      <div className="card stack">
        <h2>{v.startTime}–{endTime(v.startTime, v.durationMinutes)} · Job {v.jobNumber}</h2>
        <p className="muted small">{dayLabel(v.date)} · {v.status}</p>
        <StatusButtons v={v} onChange={(patch) => setV({ ...v, ...patch })} />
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
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
