import { useEffect, useState } from "react";
import { api } from "./api";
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

function VisitDetailView({ id, onBack }: { id: string; onBack: () => void }) {
  const [v, setV] = useState<VisitDetail | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    api<VisitDetail>("GET", `/my/visits/${id}`).then(setV).catch(() => setFailed(true));
  }, [id]);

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
