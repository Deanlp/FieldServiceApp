import { useEffect, useState, type ReactNode } from "react";
import { FEATURES } from "../domain/features";
import { VISIT_RESULTS, type VisitResult } from "../domain/job-lifecycle";
import { jobRef } from "../domain/job-number";
import { partText } from "../domain/part-text";
import { api, ApiError } from "./api";
import { ItemSearch } from "./ItemSearch";
import { Link, navigate, useAddress } from "./router";
import { dayLabel, todayInCapeTown } from "./Schedule";
import { InBigin, Thumbs } from "./TechDay";
import { applianceName, ErrorText, explain, Page, PrivateNumberNote, say, useLoad } from "./ui";
import { draftOf, draftsOf, forget, keep, NOTHING_YET, partsOf, REPORT_SENT, sendDraft, toReport, useDrafts, type Draft, type Filled, type ReportSent, type Sent } from "./unsent";

/** A visit as the server gives it to this form, for the technician and the office alike. */
interface VisitToReport {
  id: string;
  jobNumber: number;
  date: string;
  status: "Planned" | "Done";
  fromBigin: boolean;
  technicianName: string;
  customerName: string;
  appliance: { type: string; brand: string | null; model: string | null; serialNumber: string | null };
  result: VisitResult | null;
  workNotes: string | null;
  partsNeeded: { partNumber: string; description: string; quantity: number; ordered: boolean }[];
  arrived: { id: string; partNumber: string; description: string; wrong: boolean; ordered: boolean }[];
  photos: string[];
}

const ERRORS: Record<string, string> = {
  result_required: "Choose Finished or Not finished.",
  work_notes_required: "Write what was wrong and what you did. A line is enough.",
  work_notes_too_long: "The report is too long. Make it shorter.",
  parts_required: "List at least one part.",
  invalid_part: "A part needs a name of up to 200 characters, and its number can have up to 60.",
  too_long: "The model or the serial number is too long.",
  not_found: "The app doesn't know this visit. Copy your report and send it to the office, then throw it away here.",
  change_in_bigin: "This job is still written up in Bigin. Copy your report to Bigin, then throw it away here.",
  job_not_open: "This job is closed.",
};

/** What still has to be filled in, or null. The server checks the same. */
function missing(f: Filled, visit: VisitToReport | null): string | null {
  if (f.finished === null) return ERRORS.result_required!;
  if (!f.workNotes.trim()) return ERRORS.work_notes_required!;
  const ordered = visit?.partsNeeded.some((p) => p.ordered) || visit?.arrived.some((o) => o.ordered);
  if (!f.finished && f.why === "Parts needed" && partsOf(f).length + f.wrong.length === 0 && !ordered) return ERRORS.parts_required!;
  return null;
}

/** The report itself, the same for the technician and the office. */
function ReportFields({ value: f, visit, onChange }: { value: Filled; visit: VisitToReport | null; onChange: (changes: Partial<Filled>) => void }) {
  const addPart = () => f.part.trim() && onChange({ parts: partsOf(f), part: "", number: "" });
  return (
    <>
      <div className="two-col">
        <label>
          Model
          <input autoCapitalize="characters" autoComplete="off" maxLength={100} value={f.model ?? visit?.appliance.model ?? ""} onChange={(e) => onChange({ model: e.target.value })} />
        </label>
        <label>
          Serial number
          <input autoCapitalize="characters" autoComplete="off" maxLength={100} value={f.serialNumber ?? visit?.appliance.serialNumber ?? ""} onChange={(e) => onChange({ serialNumber: e.target.value })} />
        </label>
      </div>
      <fieldset>
        <legend>Is the job finished?</legend>
        {[true, false].map((yes) => (
          <label key={String(yes)} className="checkbox">
            <input type="radio" name="finished" checked={f.finished === yes} onChange={() => onChange({ finished: yes })} />
            {yes ? "Finished" : "Not finished"}
          </label>
        ))}
      </fieldset>
      {f.finished === false && (
        <label>
          Why not?
          <select value={f.why} onChange={(e) => onChange({ why: e.target.value as VisitResult })}>
            {VISIT_RESULTS.filter((r) => r !== "Finished").map((r) => <option key={r}>{r}</option>)}
          </select>
        </label>
      )}
      <label>
        What was wrong and what did you do?
        <textarea rows={4} maxLength={4000} value={f.workNotes} onChange={(e) => onChange({ workNotes: e.target.value })} placeholder="Say it in your own words" />
      </label>
      <PrivateNumberNote text={f.workNotes} />
      {f.finished === false && f.why === "Parts needed" && (
        <fieldset className="stack">
          <legend>Parts needed</legend>
          {visit?.arrived.map((o) => (
            <label key={o.id} className="checkbox">
              <input
                type="checkbox"
                checked={o.ordered || f.wrong.includes(o.id)}
                disabled={o.ordered}
                onChange={(e) => onChange({ wrong: e.target.checked ? [...f.wrong, o.id] : f.wrong.filter((id) => id !== o.id) })}
              />
              {o.description} was the wrong part
            </label>
          ))}
          <ul className="list">
            {visit?.partsNeeded.filter((p) => p.ordered).map((p, i) => <li key={`ordered-${i}`}><div>{partText(p)}<div className="muted small">Ordered</div></div></li>)}
            {f.parts.map((p, i) => (
              <li key={i}>
                <div><strong>{p.description}</strong> <span className="muted">{p.partNumber || "no number yet"}</span></div>
                <button type="button" className="secondary" aria-label={`Remove ${p.description}`} onClick={() => onChange({ parts: f.parts.filter((_, j) => j !== i) })}>×</button>
              </li>
            ))}
          </ul>
          {FEATURES.itemSearch && <ItemSearch onPick={({ itemId, partNumber, description }) => onChange({ parts: [...f.parts, { itemId, partNumber, description }] })} />}
          <div className="two-col">
            <label>Part<input maxLength={200} value={f.part} onChange={(e) => onChange({ part: e.target.value })} /></label>
            <label>Part number, if you know it<input autoCapitalize="characters" autoComplete="off" maxLength={60} value={f.number} onChange={(e) => onChange({ number: e.target.value })} /></label>
          </div>
          <button type="button" className="secondary" disabled={!f.part.trim()} onClick={addPart}>Add this part</button>
        </fieldset>
      )}
    </>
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

/** Photos go up one by one while the report is written. */
function VisitPhotos({ visit, onBusy }: { visit: VisitToReport; onBusy: (busy: boolean) => void }) {
  const [photos, setPhotos] = useState(visit.photos);
  const [uploading, setUploading] = useState(0);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => onBusy(uploading > 0), [uploading]);

  async function add(files: File[]) {
    setError(null);
    for (const file of files) {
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
  async function remove(id: string) {
    setError(null);
    try {
      await api("DELETE", `/my/visits/${visit.id}/photos/${id}`);
      setPhotos((p) => p.filter((x) => x !== id));
    } catch (err) {
      setError(explain(err, "Couldn't remove the photo."));
    }
  }

  return (
    <div className="stack">
      <h2>Photos</h2>
      <p className="muted small">Photograph the appliance, not the home or the people in it.</p>
      <Thumbs ids={photos} onRemove={remove} />
      <label className="photo-button">
        {uploading > 0 ? `Uploading ${uploading}…` : "Take or add photos"}
        <input type="file" accept="image/*" capture="environment" multiple className="unseen" onChange={(e) => { void add(Array.from(e.target.files ?? [])); e.target.value = ""; }} />
      </label>
      <ErrorText>{error}</ErrorText>
    </div>
  );
}

const MY_DAY = { to: "/my-day", label: "My day" };
const dayOf = (date: string) => (date === todayInCapeTown() ? "/my-day" : `/my-day?day=${date}`);

/** The report of one of the technician's own visits, at /visits/:id/finish. `me` is who is signed in. */
export function VisitReport({ id, me }: { id: string; me: string }) {
  const { data: visit, waiting, failed } = useLoad<VisitToReport>(`/my/visits/${id}`, "Couldn't open this visit.");
  const draft = useDrafts(me).find((d) => d.visit === id) ?? null;
  const [sent, setSent] = useState<Sent | null>(null);

  // Also when it goes by itself, because the connection is back.
  useEffect(() => {
    const done = (e: Event) => {
      const { visit: typedFor, id: saved, result } = (e as ReportSent).detail;
      if (typedFor !== id) return;
      setSent({ id: saved, result });
      window.scrollTo(0, 0);
    };
    window.addEventListener(REPORT_SENT, done);
    return () => window.removeEventListener(REPORT_SENT, done);
  }, [id]);
  useEffect(() => {
    if (sent && sent.result !== "Finished") navigate(dayOf(visit?.date ?? todayInCapeTown()), { replace: true });
  }, [sent]);

  const back = visit ? { to: `/jobs/${jobRef(visit.jobNumber)}`, label: jobRef(visit.jobNumber) } : MY_DAY;
  const sub = visit && `${jobRef(visit.jobNumber)}, ${applianceName(visit.appliance)}, ${visit.customerName}`;
  const page = (inside: ReactNode) => <Page title="Visit report" sub={sub} back={back}>{inside}</Page>;

  if (sent) return page(<ReportIsIn visit={sent.id} finished={sent.result === "Finished"} />);
  if (!visit && !(failed && draft)) return page(waiting);
  if (visit?.fromBigin && !draft) return page(<InBigin />);
  if (visit?.status === "Done" && !draft) return page(<ReportIsIn visit={visit.id} finished={visit.result === "Finished"} />);
  return page(
    <div className="stack form">
      {!visit && <>{waiting}<p className="note">What you typed is still here, and you can send it. The office looks at it if the visit has changed.</p></>}
      {visit?.status === "Done" && <p className="note">There is already a report of this visit. Yours is saved beside it, and the office looks at both.</p>}
      <WriteReport key={id} id={id} me={me} visit={visit} draft={draft} />
    </div>,
  );
}

const ReportIsIn = ({ visit, finished }: { visit: string; finished: boolean }) => (
  <>
    <p className="note good" role="status">This report is in, and the office can see it.</p>
    <div className="row fit">
      {finished && <Link className="button" to={`/visits/${visit}/message?kind=finished`}>Job finished message</Link>}
      <Link className="button secondary" to="/my-day">Back to My day</Link>
    </div>
  </>
);

function WriteReport({ id, me, visit, draft }: { id: string; me: string; visit: VisitToReport | null; draft: Draft | null }) {
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Where the phone won't keep it, it is only here. */
  const [notKept, setNotKept] = useState<Draft | null>(null);
  const now: Draft = notKept ?? draft ?? { ...NOTHING_YET, id: "", visit: id, date: visit!.date, state: "typing" };

  function write(next: Draft): boolean {
    const kept = keep(me, next);
    setNotKept(kept ? null : next);
    return kept;
  }
  /** As it is on the phone at this moment, so that two changes at once both count. */
  const latest = () => draftOf(me, id) ?? now;
  function change(changes: Partial<Filled>) {
    const was = latest();
    setError(null);
    // The server may have it already, although no answer came. With another id, what is changed now isn't taken for the same report.
    write({ ...was, ...changes, id: was.id && was.state !== "waiting" ? was.id : crypto.randomUUID(), date: visit?.date ?? was.date, state: "typing", problem: undefined });
  }

  async function save() {
    const was = latest();
    const stop = missing(was, visit);
    if (stop) return setError(stop);
    setError(null);
    if (!write({ ...was, date: visit?.date ?? was.date, state: "waiting", problem: undefined })) return setError("This phone doesn't let the app keep the report, so it can't be sent safely. Open the app outside a private window.");
    setBusy(true);
    try {
      if (await sendDraft(me, id)) say("Saved, the office can see it");
    } catch (err) {
      // While it waits, the note says so. When it was refused, that is in the draft.
      if (err instanceof ApiError && err.status === 403) setError(explain(err, "Couldn't send the report."));
    } finally {
      setBusy(false);
    }
  }

  const waiting = draft?.state === "waiting" && !busy;
  const refused = draft?.state === "refused" ? (ERRORS[draft.problem ?? ""] ?? "The report couldn't be sent. Tell the owner.") : null;
  return (
    <>
      {visit?.status === "Planned" && <VisitPhotos visit={visit} onBusy={setUploading} />}
      <fieldset className="stack" disabled={busy}>
        <ReportFields value={now} visit={visit} onChange={change} />
      </fieldset>
      {notKept && <p className="note">This phone doesn't keep what you type here. Don't close the app before the report is saved.</p>}
      <ErrorText>{error ?? refused}</ErrorText>
      {waiting ? (
        <div className="note" role="status">
          <p><strong>Not sent yet, it's kept on this phone.</strong> It goes by itself when there is a connection and the app is open.</p>
          <button onClick={save}>Try again</button>
        </div>
      ) : (
        <button className="big-button" disabled={busy || uploading} onClick={save}>{busy ? "Saving…" : "Save the visit"}</button>
      )}
      {draft && !busy && (
        <button className="link" onClick={() => { if (confirm("Throw away what you typed in this report?")) { setNotKept(null); forget(me, id); setError(null); if (!visit) navigate("/my-day", { replace: true }); } }}>
          Throw away what I typed
        </button>
      )}
    </>
  );
}

/** At the top of every screen of a technician while a report isn't sent. It also tries by itself: now, when the connection is back, and once a minute. */
export function UnsentReports({ me }: { me: string }) {
  const { path } = useAddress();
  const drafts = useDrafts(me);
  const [error, setError] = useState<string | null>(null);
  const waiting = drafts.filter((d) => d.state === "waiting");
  const any = waiting.length > 0;

  async function sendAll(byHand: boolean) {
    setError(null);
    for (const d of draftsOf(me).filter((d) => d.state === "waiting")) {
      try {
        if (await sendDraft(me, d.visit)) say("Your report is sent, the office can see it");
      } catch (err) {
        if (byHand) setError(explain(err, "Couldn't send it."));
      }
    }
  }
  useEffect(() => {
    if (!any) return;
    const go = () => { if (document.visibilityState === "visible") void sendAll(false); };
    go();
    const timer = setInterval(go, 60_000);
    window.addEventListener("online", go);
    document.addEventListener("visibilitychange", go);
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", go);
      document.removeEventListener("visibilitychange", go);
    };
  }, [any, me]);

  // On its own screen, the report says this itself.
  const here = (d: Draft) => path !== `/visits/${d.visit}/finish`;
  const refused = drafts.filter((d) => d.state === "refused").filter(here);
  const elsewhere = waiting.filter(here);
  const open = (d: Draft) => <Link key={d.visit} className="big-link" to={`/visits/${d.visit}/finish`}>Open the report of {dayLabel(d.date)}</Link>;
  return (
    <>
      {elsewhere.length > 0 && (
        <div className="note" role="status">
          <p><strong>{elsewhere.length === 1 ? "A visit report isn't sent yet." : `${elsewhere.length} visit reports aren't sent yet.`}</strong> {elsewhere.length === 1 ? "It's" : "They're"} kept on this phone.</p>
          {elsewhere.map(open)}
          <button onClick={() => sendAll(true)}>Try again</button>
          <ErrorText>{error}</ErrorText>
        </div>
      )}
      {refused.length > 0 && <div className="note bad"><p>A visit report couldn't be sent. Open it to see why.</p>{refused.map(open)}</div>}
    </>
  );
}

/** The office fills in a report for a technician, or corrects one, at /jobs/AR9010/visits/:id/report. */
export function OfficeReport({ job, visit: id }: { job: string; visit: string }) {
  const { data: visit, waiting } = useLoad<VisitToReport>(`/visits/${id}/close-out`, "Couldn't open this report.");
  const back = { to: `/jobs/${job}`, label: job };
  if (!visit) return <Page title="Visit report" back={back}>{waiting}</Page>;
  return (
    <Page title="Visit report" sub={`${jobRef(visit.jobNumber)}, ${applianceName(visit.appliance)}, ${visit.technicianName} on ${dayLabel(visit.date)}`} back={back}>
      {visit.fromBigin ? <p className="note">This job is still written up in Bigin.</p> : <CorrectReport key={visit.id} visit={visit} onSaved={() => navigate(back.to, { replace: true })} />}
    </Page>
  );
}

function CorrectReport({ visit, onSaved }: { visit: VisitToReport; onSaved: () => void }) {
  const [filled, setFilled] = useState<Filled>({
    ...NOTHING_YET,
    finished: visit.result === null ? null : visit.result === "Finished",
    why: visit.result === null || visit.result === "Finished" ? "Parts needed" : visit.result,
    workNotes: visit.workNotes ?? "",
    parts: visit.partsNeeded.filter((p) => !p.ordered),
    wrong: visit.arrived.filter((o) => o.wrong).map((o) => o.id),
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    const stop = missing(filled, visit);
    if (stop) return setError(stop);
    setError(null);
    setBusy(true);
    try {
      await api("PUT", `/visits/${visit.id}/close-out`, toReport(filled));
      say("Saved");
      onSaved();
    } catch (err) {
      setError(explain(err, "Couldn't save the report. What you typed is still here.", ERRORS));
      setBusy(false);
    }
  }
  return (
    <div className="stack form">
      <p className="muted">{visit.status === "Planned" ? `There is no report yet. Fill it in when ${visit.technicianName} can't.` : "What you change shows in the history, with what it was."}</p>
      <ReportFields value={filled} visit={visit} onChange={(changes) => setFilled((f) => ({ ...f, ...changes }))} />
      <ErrorText>{error}</ErrorText>
      <button className="big-button" disabled={busy} onClick={save}>{busy ? "Saving…" : "Save the report"}</button>
    </div>
  );
}
