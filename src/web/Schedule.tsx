import { useEffect, useState, type FormEvent } from "react";
import { FEATURES } from "../domain/features";
import { api, ApiError } from "./api";
import { rands } from "./ItemSearch";
import { TravelLine, type VisitTravel } from "./Travel";

export interface Visit {
  id: string;
  jobId: string;
  technician: { id: string; name: string };
  date: string;
  startTime: string;
  durationMinutes: number;
  status: string;
  travel: VisitTravel;
  stamps?: { status: string; at: number; lat: number | null; lng: number | null }[];
  closeOut?: {
    workNotes: string | null;
    partsUsed: { partNumber: string; description: string; quantity: number; unitPrice?: number | null }[];
    partsNeeded: { partNumber: string; description: string; quantity: number }[];
    photos: { id: string }[];
  };
}
const clock = (ms: number) => new Date(ms).toLocaleTimeString("en-ZA", { hour: "2-digit", minute: "2-digit", timeZone: "Africa/Johannesburg" });
interface Tech {
  id: string;
  name: string;
}
interface Overlap {
  visitId: string;
  jobNumber: number;
  startTime: string;
  endTime: string;
}
interface BoardVisit {
  id: string;
  jobId: string;
  technicianId: string;
  date: string;
  startTime: string;
  durationMinutes: number;
  status: string;
  jobNumber: number;
  customerName: string;
  suburb: string;
  applianceType: string;
}

export const todayInCapeTown = () => new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Johannesburg" });
const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const mondayOf = (iso: string) => addDays(iso, -((new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7));
export const dayLabel = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-ZA", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const endTime = (start: string, mins: number) => {
  const m = Number(start.slice(0, 2)) * 60 + Number(start.slice(3)) + mins;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};

const ERRORS: Record<string, string> = {
  technician_required: "Choose a Technician.",
  invalid_date: "Choose a date.",
  invalid_time: "Choose a start time.",
  fee_not_paid: "The client hasn't paid the fee yet. Refresh the page to book it anyway.",
  invalid_duration: "Duration must be between 15 minutes and 12 hours.",
  job_not_open: "This Job is closed.",
};

function OverlapNote({ overlaps }: { overlaps: Overlap[] }) {
  if (!overlaps.length) return null;
  return (
    <div className="warning" role="status">
      <strong>Overlaps another Visit</strong>
      {overlaps.map((o) => (
        <p key={o.visitId}>Job {o.jobNumber}, {o.startTime}–{o.endTime}</p>
      ))}
    </div>
  );
}

export function VisitForm({
  initial, submitLabel, onSubmit, onCancel,
}: {
  initial?: Partial<Pick<Visit, "date" | "startTime" | "durationMinutes">> & { technicianId?: string };
  submitLabel: string;
  onSubmit: (body: { technicianId: string; date: string; startTime: string; durationMinutes: number }) => Promise<Overlap[]>;
  onCancel?: () => void;
}) {
  const [techs, setTechs] = useState<Tech[]>([]);
  const [technicianId, setTechnicianId] = useState(initial?.technicianId ?? "");
  const [date, setDate] = useState(initial?.date ?? todayInCapeTown());
  const [startTime, setStartTime] = useState(initial?.startTime ?? "08:00");
  const [duration, setDuration] = useState(initial?.durationMinutes ?? 120);
  const [overlaps, setOverlaps] = useState<Overlap[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<Tech[]>("GET", "/technicians").then((t) => {
      setTechs(t);
      if (!technicianId && t.length === 1) setTechnicianId(t[0]!.id);
    });
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      setOverlaps(await onSubmit({ technicianId, date, startTime, durationMinutes: duration }));
    } catch (err) {
      setError((err instanceof ApiError && ERRORS[err.code]) || "Couldn't save the Visit.");
    }
  }

  return (
    <form onSubmit={submit} className="stack">
      <div className="row">
        <label>
          Technician
          <select required value={technicianId} onChange={(e) => setTechnicianId(e.target.value)}>
            <option value="">Choose…</option>
            {techs.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </label>
        <label>
          Date
          <input type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
      </div>
      <div className="row">
        <label>
          Start
          <input type="time" required step={900} value={startTime} onChange={(e) => setStartTime(e.target.value)} />
        </label>
        <label>
          Duration
          <select value={duration} onChange={(e) => setDuration(Number(e.target.value))}>
            {[30, 60, 90, 120, 180, 240].map((m) => <option key={m} value={m}>{m < 60 ? `${m} min` : `${m / 60} h`}</option>)}
          </select>
        </label>
      </div>
      <OverlapNote overlaps={overlaps} />
      {error && <p className="error" role="alert">{error}</p>}
      <div className="row">
        {onCancel && <button type="button" className="secondary" onClick={onCancel}>Cancel</button>}
        <button>{submitLabel}</button>
      </div>
    </form>
  );
}

/** Visits on a Job, with booking and moving. */
export function JobVisits({ jobId, open, feeDue, onChanged }: { jobId: string; open: boolean; feeDue: boolean; onChanged: () => void }) {
  const [visits, setVisits] = useState<Visit[]>([]);
  const [booking, setBooking] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const load = () => api<Visit[]>("GET", `/jobs/${jobId}/visits`).then(setVisits);
  useEffect(() => {
    load();
  }, [jobId]);
  // Km is worked out in the background after booking: look again shortly while any is pending.
  const pending = visits.some((v) => v.travel.pending && !v.travel.error);
  useEffect(() => {
    if (!pending) return;
    const t = setTimeout(() => load().then(onChanged), 3000);
    return () => clearTimeout(t);
  }, [pending, visits]);
  const kmChanged = async () => {
    await load();
    onChanged();
  };

  return (
    <section className="stack">
      <h3>Visits</h3>
      {visits.length === 0 && <p className="muted">No Visits yet.</p>}
      <ul className="list">
        {visits.map((v) =>
          editing === v.id ? (
            <li key={v.id} className="card">
              <VisitForm
                initial={{ technicianId: v.technician.id, date: v.date, startTime: v.startTime, durationMinutes: v.durationMinutes }}
                submitLabel="Save"
                onCancel={() => setEditing(null)}
                onSubmit={async (body) => {
                  const res = await api<{ warnings: Overlap[] }>("PATCH", `/visits/${v.id}`, body);
                  await load();
                  onChanged();
                  if (!res.warnings.length) setEditing(null);
                  return res.warnings;
                }}
              />
            </li>
          ) : (
            <li key={v.id}>
              <div>
                <strong>{dayLabel(v.date)} {v.startTime}–{endTime(v.startTime, v.durationMinutes)}</strong>
                <div className="muted small">{v.technician.name} · {v.status}</div>
                {FEATURES.travelKm && <TravelLine visitId={v.id} travel={v.travel} onChanged={kmChanged} />}
                {v.closeOut?.workNotes && <p className="notes">{v.closeOut.workNotes}</p>}
                {v.closeOut && v.closeOut.partsUsed.length > 0 && (
                  <div className="small">Fitted: {v.closeOut.partsUsed.map((p) => `${p.quantity} × ${p.partNumber} ${p.description}${p.unitPrice != null ? ` @ ${rands(p.unitPrice)}` : ""}`).join("; ")}</div>
                )}
                {v.closeOut && v.closeOut.partsNeeded.length > 0 && (
                  <div className="small"><strong>Parts needed:</strong> {v.closeOut.partsNeeded.map((p) => `${p.quantity} × ${p.partNumber} ${p.description}`).join("; ")}</div>
                )}
                {v.closeOut && v.closeOut.photos.length > 0 && (
                  <div className="thumbs">
                    {v.closeOut.photos.map((ph) => (
                      <div key={ph.id} className="thumb"><a href={`/api/photos/${ph.id}`} target="_blank" rel="noreferrer"><img src={`/api/photos/${ph.id}`} alt="Visit photo" loading="lazy" /></a></div>
                    ))}
                  </div>
                )}
                {v.stamps && v.stamps.length > 0 && (
                  <div className="muted small">
                    {v.stamps.map((st) => `${st.status} ${clock(st.at)}${FEATURES.liveMap && st.lat === null ? " (no location)" : ""}`).join(" · ")}
                  </div>
                )}
              </div>
              {open && v.status === "Scheduled" && <button className="secondary" onClick={() => setEditing(v.id)}>Move</button>}
            </li>
          ),
        )}
      </ul>
      {open &&
        (booking ? (
          <div className="card stack">
            {feeDue && <p className="warning">The client hasn't paid the fee yet.</p>}
            <VisitForm
              submitLabel={feeDue ? "Book it anyway" : "Book Visit"}
              onCancel={() => setBooking(false)}
              onSubmit={async (body) => {
                const res = await api<{ warnings: Overlap[] }>("POST", `/jobs/${jobId}/visits`, { ...body, withoutFee: feeDue });
                await load();
                onChanged();
                if (!res.warnings.length) setBooking(false);
                return res.warnings;
              }}
            />
          </div>
        ) : (
          <button onClick={() => setBooking(true)}>{visits.length ? "Book another Visit" : "Schedule a Visit"}</button>
        ))}
    </section>
  );
}

/** Day / week board per Technician. */
export function Board({ onOpenJob }: { onOpenJob: (jobId: string) => void }) {
  const [mode, setMode] = useState<"day" | "week">("week");
  const [anchor, setAnchor] = useState(todayInCapeTown());
  const [data, setData] = useState<{ technicians: Tech[]; visits: BoardVisit[] } | null>(null);
  const from = mode === "day" ? anchor : mondayOf(anchor);
  const days = mode === "day" ? [anchor] : Array.from({ length: 7 }, (_, i) => addDays(from, i));
  const to = days[days.length - 1]!;

  useEffect(() => {
    setData(null);
    api<{ technicians: Tech[]; visits: BoardVisit[] }>("GET", `/schedule?from=${from}&to=${to}`).then(setData);
  }, [from, to]);

  const step = mode === "day" ? 1 : 7;
  return (
    <section className="stack">
      <div className="row">
        <div className="segmented">
          <button className={mode === "day" ? "" : "secondary"} onClick={() => setMode("day")}>Day</button>
          <button className={mode === "week" ? "" : "secondary"} onClick={() => setMode("week")}>Week</button>
        </div>
        <div className="segmented">
          <button className="secondary" aria-label="Previous" onClick={() => setAnchor(addDays(anchor, -step))}>‹</button>
          <button className="secondary" onClick={() => setAnchor(todayInCapeTown())}>Today</button>
          <button className="secondary" aria-label="Next" onClick={() => setAnchor(addDays(anchor, step))}>›</button>
        </div>
      </div>
      <p className="muted">{mode === "day" ? dayLabel(from) : `${dayLabel(from)} – ${dayLabel(to)}`}</p>
      {!data ? (
        <p className="muted">Loading…</p>
      ) : data.technicians.length === 0 ? (
        <p className="muted">Add a Technician under Users to start scheduling.</p>
      ) : (
        <div className="board">
          {data.technicians.map((t) => (
            <div key={t.id} className="board-tech" style={{ ["--days" as string]: days.length }}>
              <h3>{t.name}</h3>
              {days.map((d) => {
                const vs = data.visits.filter((v) => v.technicianId === t.id && v.date === d);
                return (
                  <div key={d} className={`board-day${d === todayInCapeTown() ? " today" : ""}`}>
                    {mode === "week" && <div className="muted small">{dayLabel(d)}</div>}
                    {vs.length === 0 ? (
                      <div className="muted small">—</div>
                    ) : (
                      vs.map((v) => (
                        <button key={v.id} className={`board-visit status-${v.status.replace(/\s/g, "-").toLowerCase()}`} onClick={() => onOpenJob(v.jobId)}>
                          <strong>{v.startTime}–{endTime(v.startTime, v.durationMinutes)}</strong> Job {v.jobNumber}
                          <span>{v.customerName} · {v.suburb} · {v.applianceType}</span>
                          <span className="small">{v.status}</span>
                        </button>
                      ))
                    )}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
