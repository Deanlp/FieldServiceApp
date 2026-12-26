import { useEffect, useRef, useState, type FormEvent } from "react";
import { FEATURES } from "../domain/features";
import type { VisitResult } from "../domain/job-lifecycle";
import { jobRef } from "../domain/job-number";
import { partText } from "../domain/part-text";
import { api } from "./api";
import { rands } from "./ItemSearch";
import { Link, setQuery, useAddress } from "./router";
import { TravelLine, type VisitTravel } from "./Travel";
import { applianceName, ErrorText, explain, Page, Pill, say, useLoad } from "./ui";

export interface Visit {
  id: string;
  jobId: string;
  technician: { id: string; name: string };
  date: string;
  status: "Planned" | "Done";
  travel: VisitTravel;
  closeOut?: {
    result: VisitResult | null;
    workNotes: string | null;
    partsUsed: { partNumber: string; description: string; quantity: number; unitPrice?: number | null }[];
    partsNeeded: { partNumber: string; description: string; quantity: number; wrong?: true }[];
    photos: { id: string }[];
  };
}
interface Tech {
  id: string;
  name: string;
}
/** What the planner shows of a job, on a day or waiting for one. */
interface PlannerJob {
  jobId: string;
  jobNumber: number;
  customerName: string;
  address: { line: string; suburb: string };
  appliance: { type: string; brand: string | null };
  isReturn: boolean;
  fromBigin: boolean;
}
type Stop = PlannerJob & { id: string; technicianId: string; date: string; status: "Planned" | "Done" };
type Waiting = PlannerJob & { labels: string[]; planned: { date: string; technician: string } | null };
interface Plan {
  technicians: (Tech & { canBePlanned: boolean })[];
  visits: Stop[];
  toBook: Waiting[];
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
const ERRORS: Record<string, string> = {
  technician_required: "Choose a technician.",
  invalid_date: "Choose a date.",
  fee_not_paid: "The client hasn't paid the fee yet. Refresh the page to book it anyway.",
  job_not_open: "This job is closed.",
  visit_already_planned: "This job already has a visit planned. Move that one, or take it off its day first.",
  visit_not_editable: "The report of this visit is already in, so it stays where it is.",
  visit_started: "The technician has already added photos to this visit, so it can't be taken off. Move it to another day, or wait for the report.",
};

/** How a visit ended. Nothing for one that is planned, or that comes from Bigin. */
export const ResultPill = ({ result }: { result: VisitResult | null | undefined }) => (result ? <Pill tone={result === "Finished" ? "good" : "warn"}>{result}</Pill> : null);
export const neededText = (parts: { partNumber: string; description: string; quantity: number; wrong?: true }[]) => parts.map((p) => partText(p) + (p.wrong ? " (the one that came was wrong)" : "")).join("; ");

/** Who goes, and on which day. The order of the stops is set in the planner. */
export function VisitForm({ initial, submitLabel, onSubmit, onCancel }: {
  initial?: { technicianId?: string; date?: string };
  submitLabel: string;
  onSubmit: (body: { technicianId: string; date: string }) => Promise<void>;
  onCancel?: () => void;
}) {
  const [techs, setTechs] = useState<Tech[]>([]);
  const [technicianId, setTechnicianId] = useState(initial?.technicianId ?? "");
  const [date, setDate] = useState(initial?.date ?? todayInCapeTown());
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
      await onSubmit({ technicianId, date });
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
      <ErrorText>{error}</ErrorText>
      <div className="row">
        {onCancel && <button type="button" className="secondary" onClick={onCancel}>Cancel</button>}
        <button>{submitLabel}</button>
      </div>
    </form>
  );
}

/** Visits on a Job, with booking and moving while it is `open`. */
export function JobVisits({ jobId, job, visits: { data, reload: load, waiting }, planning, setPlanning, open, feeDue, onChanged }: {
  jobId: string;
  /** Its number, for the address of a report. */
  job: string;
  visits: Pick<ReturnType<typeof useLoad<Visit[]>>, "data" | "reload" | "waiting">;
  /** Which form is open: for a new visit, or for the one with this id. */
  planning: "new" | { visit: string } | null;
  setPlanning: (what: "new" | { visit: string } | null) => void;
  open: boolean;
  feeDue: boolean;
  onChanged: () => void;
}) {
  const visits = data ?? [];
  const booking = planning === "new";
  const editing = planning === null || planning === "new" ? null : planning.visit;
  const [error, setError] = useState<string | null>(null);
  const planned = visits.some((v) => v.status === "Planned");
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

  async function takeOff(v: Visit) {
    setError(null);
    try {
      await api("DELETE", `/visits/${v.id}`);
      say("The visit is off the planner");
    } catch (err) {
      setError(explain(err, "Couldn't take the visit off.", ERRORS));
    }
    await kmChanged();
  }

  return (
    <section id="visits" tabIndex={-1}>
      <h2>Visits</h2>
      {waiting}
      {data?.length === 0 && <p className="muted">No visits yet.</p>}
      <ul className="list">
        {visits.map((v) =>
          editing === v.id ? (
            <li key={v.id}>
              <VisitForm
                initial={{ technicianId: v.technician.id, date: v.date }}
                submitLabel="Save"
                onCancel={() => setPlanning(null)}
                onSubmit={async (body) => {
                  await api("PATCH", `/visits/${v.id}`, body);
                  await load();
                  onChanged();
                  say("The visit is moved");
                  setPlanning(null);
                }}
              />
            </li>
          ) : (
            <li key={v.id}>
              <div>
                <strong>{dayLabel(v.date)}</strong> <ResultPill result={v.closeOut?.result} />
                <div className="muted small">{v.technician.name}, {v.status.toLowerCase()}</div>
                {FEATURES.travelKm && <TravelLine visitId={v.id} travel={v.travel} onChanged={kmChanged} />}
                {v.closeOut?.workNotes && <p className="notes">{v.closeOut.workNotes}</p>}
                {v.closeOut && v.closeOut.partsUsed.length > 0 && (
                  <div className="small">Fitted: {v.closeOut.partsUsed.map((p) => `${partText(p)}${p.unitPrice != null ? ` @ ${rands(p.unitPrice)}` : ""}`).join("; ")}</div>
                )}
                {v.closeOut && v.closeOut.partsNeeded.length > 0 && (
                  <div className="small"><strong>Parts needed:</strong> {neededText(v.closeOut.partsNeeded)}</div>
                )}
              </div>
              {open && (v.status === "Done" || v.date <= todayInCapeTown()) && (
                <Link className="button secondary" to={`/jobs/${job}/visits/${v.id}/report`}>{v.status === "Done" ? "Correct the report" : "Fill in the report"}</Link>
              )}
              {open && v.status === "Planned" && (
                <div className="stop-buttons">
                  <button className="secondary" onClick={() => setPlanning({ visit: v.id })}>Move</button>
                  <button className="secondary" onClick={() => takeOff(v)}>Take off</button>
                </div>
              )}
            </li>
          ),
        )}
      </ul>
      <ErrorText>{error}</ErrorText>
      {open &&
        (booking ? (
          <div className="card stack">
            {feeDue && <p className="note">The client hasn't paid the fee yet.</p>}
            <VisitForm
              submitLabel={feeDue ? "Book it anyway" : "Book the visit"}
              onCancel={() => setPlanning(null)}
              onSubmit={async (body) => {
                await api("POST", `/jobs/${jobId}/visits`, { ...body, withoutFee: feeDue });
                await load();
                onChanged();
                say("The visit is booked");
                setPlanning(null);
              }}
            />
          </div>
        ) : (
          data && !planned && <button className="secondary" onClick={() => setPlanning("new")}>{visits.length ? "Book another visit" : "Book a visit"}</button>
        ))}
    </section>
  );
}

/** Which day it is at /planner?day=2026-12-28: the jobs that wait on one side, and each technician's stops in driving order on the other. */
export function Planner() {
  const { query } = useAddress();
  const today = todayInCapeTown();
  const asked = query.get("day") ?? "";
  const day = /^\d{4}-\d{2}-\d{2}$/.test(asked) && !Number.isNaN(Date.parse(asked)) ? asked : today;
  const days = Array.from({ length: 7 }, (_, i) => addDays(mondayOf(day), i));
  const { data, reload, waiting } = useLoad<Plan>(`/schedule?from=${days[0]}&to=${days[6]}`, "Couldn't load the planner.");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** The stop that is moved to another day or technician. */
  const [moving, setMoving] = useState<string | null>(null);
  /** The job that was given a day last, so that its client can be told. */
  const [told, setTold] = useState<{ job: string; name: string; when: string } | null>(null);
  const go = (to: string) => {
    setMoving(null);
    setQuery({ day: to === today ? null : to });
  };

  // On a phone the days don't all fit: show the one that is chosen.
  const chosen = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const [chip, row] = [chosen.current, chosen.current?.parentElement];
    if (chip && row) row.scrollLeft = chip.offsetLeft - row.offsetLeft - (row.clientWidth - chip.offsetWidth) / 2;
  }, [day, data]);

  /** Does one thing, and then shows the day as it is now, also when somebody else changed it in the meantime. */
  async function act(what: string, work: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (err) {
      setError(explain(err, what, ERRORS));
    }
    await reload();
    setBusy(false);
  }
  const add = (job: Waiting, t: Tech) =>
    act(`Couldn't add ${jobRef(job.jobNumber)}.`, async () => {
      await api("POST", `/jobs/${job.jobId}/visits`, { technicianId: t.id, date: day, withoutFee: true });
      setTold({ job: jobRef(job.jobNumber), name: job.customerName, when: `${dayLabel(day)} with ${t.name}` });
    });

  const technicians = data?.technicians.filter((t) => t.canBePlanned || data.visits.some((v) => v.technicianId === t.id && v.date === day)) ?? [];
  const canGo = technicians.filter((t) => t.canBePlanned);
  return (
    <Page title="Planner" sub="Pick a day, then add jobs in the order you'll drive">
      <div className="chips scroll" role="group" aria-label="Day">
        <button aria-label="The week before" onClick={() => go(addDays(day, -7))}>‹</button>
        {days.map((d) => (
          <button key={d} ref={d === day ? chosen : undefined} aria-pressed={d === day} onClick={() => go(d)}>
            {d === today ? "Today" : dayLabel(d)}{data && ` (${data.visits.filter((v) => v.date === d).length})`}
          </button>
        ))}
        <button aria-label="The week after" onClick={() => go(addDays(day, 7))}>›</button>
        {!days.includes(today) && <button onClick={() => go(today)}>Today</button>}
      </div>
      {told && (
        <p className="note good" role="status">
          {told.job}, {told.name}, is on {told.when}. <Link className="inline" to={`/jobs/${told.job}/message?kind=booked`}>Tell the client the day</Link>
        </p>
      )}
      <ErrorText>{error}</ErrorText>
      {!data ? (
        waiting
      ) : technicians.length === 0 && data.toBook.length === 0 ? (
        <p className="muted">There are no technicians yet. The owner adds them under Users in the menu.</p>
      ) : (
        <div className="planner" aria-busy={busy}>
          <section>
            <h2>To book ({data.toBook.length})</h2>
            {data.toBook.length === 0 && <p className="muted">Nothing is waiting to be booked.</p>}
            <ul className="list">
              {data.toBook.map((j) => (
                <li key={j.jobId} className="to-book">
                  <div>
                    <Link className="big-link" to={`/jobs/${jobRef(j.jobNumber)}`}><span><strong>{jobRef(j.jobNumber)}</strong> {applianceName(j.appliance)}</span></Link>
                    <div>{[j.address.line, j.address.suburb].filter(Boolean).join(", ")}</div>
                    <div className="muted small">{j.customerName}. {j.isReturn ? "Return visit" : "First visit"}</div>
                    {j.labels.map((l) => <Pill key={l} tone="warn">{l}</Pill>)}
                  </div>
                  {j.planned ? (
                    <p className="note">There's no report yet from {dayLabel(j.planned.date)}, {j.planned.technician}. <button className="link inline" onClick={() => go(j.planned!.date)}>Go to that day</button></p>
                  ) : j.fromBigin ? (
                    <p className="muted small">Book this one in Bigin for now.</p>
                  ) : (
                    <div className="row fit">
                      {canGo.map((t) => <button key={t.id} className="secondary" disabled={busy} onClick={() => add(j, t)}>{j.labels.includes("Waiting for fee") ? "Add anyway to" : "Add to"} {t.name}</button>)}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </section>
          <div className="planner-days">
            {technicians.map((t) => {
              const stops = data.visits.filter((v) => v.technicianId === t.id && v.date === day);
              return (
                <section key={t.id} aria-label={t.name}>
                  <h2>{t.name}, {day === today ? "today" : dayLabel(day)}</h2>
                  {stops.length === 0 && <p className="muted">Nothing planned.</p>}
                  <ol className="stops">
                    {stops.map((v, i) => {
                      const ref = jobRef(v.jobNumber);
                      return (
                        <li key={v.id} className={v.status === "Done" ? "done" : ""}>
                          <span className="stop-number">{i + 1}</span>
                          <div>
                            <Link className="big-link" to={`/jobs/${ref}`}><span><strong>{ref}</strong> {v.appliance.type}</span></Link>
                            <div className="muted small">{[v.address.suburb || v.address.line, v.customerName].filter(Boolean).join(", ")}</div>
                            {v.isReturn && <Pill tone="main">Return visit</Pill>}
                            {v.status === "Done" && <Pill tone="good">Done</Pill>}
                          </div>
                          {v.status === "Planned" && !v.fromBigin && moving !== v.id && (
                            <div className="stop-buttons">
                              {i > 0 && <button className="secondary" disabled={busy} aria-label={`Move ${ref} up`} onClick={() => act("Couldn't move it.", () => api("POST", `/visits/${v.id}/move`, { to: "earlier" }))}>↑</button>}
                              {i < stops.length - 1 && <button className="secondary" disabled={busy} aria-label={`Move ${ref} down`} onClick={() => act("Couldn't move it.", () => api("POST", `/visits/${v.id}/move`, { to: "later" }))}>↓</button>}
                              <button className="secondary" disabled={busy} aria-label={`Move ${ref} to another day or technician`} onClick={() => setMoving(v.id)}>Move</button>
                              <button
                                className="secondary" disabled={busy} aria-label={`Take ${ref} off this day`}
                                onClick={() => act(`Couldn't take ${ref} off.`, async () => { await api("DELETE", `/visits/${v.id}`); setTold(null); say(`${ref} is back in To book`); })}
                              >
                                ×
                              </button>
                            </div>
                          )}
                          {moving === v.id && (
                            <div className="stop-form">
                              <VisitForm
                                initial={{ technicianId: v.technicianId, date: v.date }}
                                submitLabel="Move it"
                                onCancel={() => setMoving(null)}
                                onSubmit={async (body) => {
                                  await api("PATCH", `/visits/${v.id}`, body);
                                  setMoving(null);
                                  if (body.date !== v.date || body.technicianId !== v.technicianId) setTold({ job: ref, name: v.customerName, when: `${dayLabel(body.date)} with ${data.technicians.find((x) => x.id === body.technicianId)?.name ?? "another technician"}` });
                                  await reload();
                                }}
                              />
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ol>
                </section>
              );
            })}
          </div>
        </div>
      )}
    </Page>
  );
}
