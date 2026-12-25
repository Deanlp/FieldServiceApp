import { useEffect, useState, type FormEvent } from "react";
import { FEATURES } from "../domain/features";
import { jobRef } from "../domain/job-number";
import { api } from "./api";
import { rands } from "./ItemSearch";
import { Link, setQuery, useAddress } from "./router";
import { TravelLine, type VisitTravel } from "./Travel";
import { ErrorText, explain, Page, say, useLoad } from "./ui";

export interface Visit {
  id: string;
  jobId: string;
  technician: { id: string; name: string };
  date: string;
  /** Null: it came from Bigin, which has a day and no time. */
  startTime: string | null;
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
  startTime: string | null;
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

/** "08:00 to 10:00", or nothing when only the day is known. */
export const times = (v: { startTime: string | null; durationMinutes: number }) => (v.startTime ? `${v.startTime} to ${endTime(v.startTime, v.durationMinutes)}` : "");

const ERRORS: Record<string, string> = {
  technician_required: "Choose a technician.",
  invalid_date: "Choose a date.",
  invalid_time: "Choose a start time.",
  fee_not_paid: "The client hasn't paid the fee yet. Refresh the page to book it anyway.",
  invalid_duration: "Duration must be between 15 minutes and 12 hours.",
  job_not_open: "This job is closed.",
};

function OverlapNote({ overlaps }: { overlaps: Overlap[] }) {
  if (!overlaps.length) return null;
  return (
    <div className="note" role="status">
      <strong>It overlaps another visit</strong>
      {overlaps.map((o) => (
        <p key={o.visitId}>{jobRef(o.jobNumber)}, {o.startTime} to {o.endTime}</p>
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
  const [duration, setDuration] = useState(initial?.durationMinutes || 120);
  const [overlaps, setOverlaps] = useState<Overlap[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<Tech[]>("GET", "/technicians").then((t) => {
      setTechs(t);
      // A visit from Bigin may be with somebody who has no login here.
      if (technicianId && !t.some((x) => x.id === technicianId)) setTechnicianId("");
      if (!technicianId && t.length === 1) setTechnicianId(t[0]!.id);
    }, (err) => setError(explain(err, "Couldn't load the technicians.")));
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      setOverlaps(await onSubmit({ technicianId, date, startTime, durationMinutes: duration }));
    } catch (err) {
      setError(explain(err, "Couldn't save the visit.", ERRORS));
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
      <ErrorText>{error}</ErrorText>
      <div className="row">
        {onCancel && <button type="button" className="secondary" onClick={onCancel}>Cancel</button>}
        <button>{submitLabel}</button>
      </div>
    </form>
  );
}

/** Visits on a Job, with booking and moving while it is `open`. */
export function JobVisits({ jobId, open, feeDue, onChanged }: { jobId: string; open: boolean; feeDue: boolean; onChanged: () => void }) {
  const { data, reload: load, waiting } = useLoad<Visit[]>(`/jobs/${jobId}/visits`, "Couldn't load the visits.");
  const visits = data ?? [];
  const [booking, setBooking] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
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
    <section>
      <h2>Visits</h2>
      {waiting}
      {data?.length === 0 && <p className="muted">No visits yet.</p>}
      <ul className="list">
        {visits.map((v) =>
          editing === v.id ? (
            <li key={v.id}>
              <VisitForm
                initial={{ technicianId: v.technician.id, date: v.date, startTime: v.startTime, durationMinutes: v.durationMinutes }}
                submitLabel="Save"
                onCancel={() => setEditing(null)}
                onSubmit={async (body) => {
                  const res = await api<{ warnings: Overlap[] }>("PATCH", `/visits/${v.id}`, body);
                  await load();
                  onChanged();
                  say("The visit is saved");
                  if (!res.warnings.length) setEditing(null);
                  return res.warnings;
                }}
              />
            </li>
          ) : (
            <li key={v.id}>
              <div>
                <strong>{[dayLabel(v.date), times(v)].filter(Boolean).join(", ")}</strong>
                <div className="muted small">{v.technician.name}, {v.status.toLowerCase()}</div>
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
            {feeDue && <p className="note">The client hasn't paid the fee yet.</p>}
            <VisitForm
              submitLabel={feeDue ? "Book it anyway" : "Book the visit"}
              onCancel={() => setBooking(false)}
              onSubmit={async (body) => {
                const res = await api<{ warnings: Overlap[] }>("POST", `/jobs/${jobId}/visits`, { ...body, withoutFee: feeDue });
                await load();
                onChanged();
                say("The visit is booked");
                if (!res.warnings.length) setBooking(false);
                return res.warnings;
              }}
            />
          </div>
        ) : (
          data && <button className="secondary" onClick={() => setBooking(true)}>{visits.length ? "Book another visit" : "Book a visit"}</button>
        ))}
    </section>
  );
}

/** The day or the week of every technician, at /planner?day=2026-12-28&view=week. */
export function Planner() {
  const { query } = useAddress();
  const today = todayInCapeTown();
  const asked = query.get("day") ?? "";
  const anchor = /^\d{4}-\d{2}-\d{2}$/.test(asked) && !Number.isNaN(Date.parse(asked)) ? asked : today;
  // A phone has room for a day, and a computer for the week.
  const mode = query.get("view") ?? (window.matchMedia("(min-width: 900px)").matches ? "week" : "day");
  const from = mode === "day" ? anchor : mondayOf(anchor);
  const days = mode === "day" ? [anchor] : Array.from({ length: 7 }, (_, i) => addDays(from, i));
  const to = days[days.length - 1]!;
  const { data, waiting } = useLoad<{ technicians: Tech[]; visits: BoardVisit[] }>(`/schedule?from=${from}&to=${to}`, "Couldn't load the planner.");

  const step = mode === "day" ? 1 : 7;
  const go = (day: string) => setQuery({ day: day === today ? null : day });
  return (
    <Page title="Planner" sub={mode === "day" ? dayLabel(from) : `${dayLabel(from)} to ${dayLabel(to)}`}>
      <div className="chips">
        <button aria-pressed={mode === "day"} onClick={() => setQuery({ view: "day" })}>Day</button>
        <button aria-pressed={mode !== "day"} onClick={() => setQuery({ view: "week" })}>Week</button>
        <button aria-label={mode === "day" ? "The day before" : "The week before"} onClick={() => go(addDays(anchor, -step))}>‹</button>
        <button onClick={() => go(today)}>Today</button>
        <button aria-label={mode === "day" ? "The day after" : "The week after"} onClick={() => go(addDays(anchor, step))}>›</button>
      </div>
      {!data ? (
        waiting
      ) : data.technicians.length === 0 ? (
        <p className="muted">There are no technicians yet. The owner adds them under Users in the menu.</p>
      ) : (
        <div className="board">
          {data.technicians.map((t) => (
            <section key={t.id} className="board-tech" style={{ ["--days" as string]: days.length }}>
              <h2>{t.name}</h2>
              {days.map((d) => {
                const vs = data.visits.filter((v) => v.technicianId === t.id && v.date === d);
                return (
                  <div key={d} className={`board-day${d === today ? " today" : ""}`}>
                    {mode !== "day" && <h3 className="small">{dayLabel(d)}{d === today && ", today"}</h3>}
                    {vs.length === 0 ? (
                      <p className="muted small">Nothing planned</p>
                    ) : (
                      vs.map((v) => (
                        <Link key={v.id} className={`board-visit${v.status === "Done" ? " done" : ""}`} to={`/jobs/${jobRef(v.jobNumber)}`}>
                          <strong>{jobRef(v.jobNumber)} {v.applianceType}</strong>
                          <span className="small">{[times(v), v.status.toLowerCase()].filter(Boolean).join(", ")}</span>
                          <span className="muted small">{[v.suburb, v.customerName].filter(Boolean).join(", ")}</span>
                        </Link>
                      ))
                    )}
                  </div>
                );
              })}
            </section>
          ))}
        </div>
      )}
    </Page>
  );
}
