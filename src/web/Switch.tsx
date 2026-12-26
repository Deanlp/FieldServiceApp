import { useEffect, useState, type ReactNode } from "react";
import { jobRef } from "../domain/job-number";
import { api } from "./api";
import { Link } from "./router";
import { dayLabel } from "./Schedule";
import { applianceName, ErrorText, explain, Page, Pill, say, StatusPill, useLoad } from "./ui";

interface View {
  connected: boolean;
  checks: Record<"copy" | "leftOut" | "jobs" | "number" | "putBack", boolean>;
  ready: boolean;
  copy: { on: boolean; busy: boolean; finishedAt: number | null; readAllAt: number | null; error: string | null };
  leftOut: { words: string; accepted: boolean; rows: { reason: string; n: number }[] };
  jobs: { total: number; checked: number };
  number: { highest: number | null; isHere: boolean; next: number; own: number };
  switched: { at: number; by: string; canGoBackUntil: number } | null;
  wentBackAt: number | null;
  putBack: { jobs: { id: string; number: number; name: string; isNew: boolean }[]; contacts: { id: string; name: string }[] };
}

const ERRORS: Record<string, string> = {
  not_ready: "Not everything is ready any more. Look at the list again.",
  other_number: "That isn't the highest number that the app found in Bigin. Look in Bigin again, and don't switch until the two are the same.",
  changed_in_bigin: "Somebody changed something in Bigin since the last copy. Make sure that nobody works there any more, and wait for the next copy.",
  bigin_unreachable: "Bigin didn't answer, so the app can't tell whether something changed there. Try again in a few minutes.",
  already_switched: "The switch is made already.",
  not_switched: "You are back in Bigin already.",
  too_late: "It's more than two days ago, so going back is no longer possible from here.",
  changed_meanwhile: "The list has changed since. Look at it again.",
};
const LEFT_OUT: Record<string, [one: string, more: string]> = {
  no_job_number: ["job without a number", "jobs without a number"],
  number_twice: ["job with a number that another job has", "jobs with a number that another job has"],
  no_contact: ["job without a contact", "jobs without a contact"],
  unknown_stage: ["job in a stage that the app doesn't know", "jobs in a stage that the app doesn't know"],
  no_job: ["visit without a job", "visits without a job"],
  two_matches: ["person or company that could be two here", "people or companies that could be two here"],
};
const when = (ms: number) => new Date(ms).toLocaleString("en-ZA", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Africa/Johannesburg" });
const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;

/** The owner's screen for the day of the switch, at /switch (ADR 0030). docs/switch-day.md says what to do in which order. */
export function Switch() {
  const { data: view, setData, reload, waiting } = useLoad<View>("/switch", "Couldn't load this.");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [typed, setTyped] = useState("");

  // The copy goes on by itself in the meantime, and others tick jobs.
  useEffect(() => {
    if (!view || view.switched) return;
    const t = setInterval(() => void reload(), 30_000);
    return () => clearInterval(t);
  }, [view, reload]);

  async function press(action: "leave-out" | "go" | "back" | "in-bigin", body: object, done: string, question?: string) {
    if (question && !confirm(question)) return;
    setBusy(true);
    try {
      setData(await api<View>("POST", `/switch/${action}`, body));
      setError(null);
      setTyped("");
      say(done);
    } catch (err) {
      setError(explain(err, "That didn't work.", ERRORS));
      await reload();
    }
    setBusy(false);
  }

  const back = { to: "/people", label: "People" };
  if (!view) return <Page title="Switch from Bigin" back={back}>{waiting}</Page>;
  const { checks, copy, leftOut, jobs, number, switched, putBack } = view;

  if (switched) {
    return (
      <Page title="Switch from Bigin" back={back}>
        <p className="note good">You work in the app since {when(switched.at)}. {switched.by} made the switch.</p>
        <ErrorText>{error}</ErrorText>
        <p>Nothing is copied from Bigin any more, and everything can be changed here. The next new job is {jobRef(number.next)}.</p>
        <p>Use Bigin only to look things up. Make the last backup of it under Photos and backup of Bigin before you end it.</p>
        {Date.now() <= switched.canGoBackUntil && (
          <section className="card stack">
            <h2>If something is wrong</h2>
            <p>You can go back to Bigin until {when(switched.canGoBackUntil)}. The app then follows Bigin again, and lists what was done here in the meantime, so that you can type it into Bigin.</p>
            <button className="secondary" disabled={busy} onClick={() => press("back", {}, "You are back in Bigin", "Go back to Bigin? Everybody has to work in Bigin again from now on.")}>Go back to Bigin</button>
          </section>
        )}
      </Page>
    );
  }

  return (
    <Page title="Switch from Bigin" back={back} sub="From then on everybody works in this app, and nothing is copied any more">
      {view.wentBackAt !== null && <p className="note">You went back to Bigin on {when(view.wentBackAt)}.</p>}
      <ErrorText>{error}</ErrorText>
      <div className="stack">
        {!checks.putBack && (
          <Check ok={false} title="Type what was done here into Bigin">
            <p>This was changed in the app while you worked in it. Open each one, type it into Bigin, and then say so here.</p>
            <ul className="plain">
              {putBack.jobs.map((j) => (
                <li key={j.id} className="row fit">
                  <span><Link className="big-link" to={`/jobs/${jobRef(j.number)}`}>{jobRef(j.number)}</Link> {j.name}{j.isNew && ", a new job: make it in Bigin"}</span>
                  <button className="secondary" disabled={busy} aria-label={`${jobRef(j.number)} is in Bigin`} onClick={() => press("in-bigin", { job: j.id }, `${jobRef(j.number)} is in Bigin`, j.isNew ? "Is this job in Bigin now? The one here is closed, and the one from Bigin takes its place." : "Is all of it in Bigin now? What Bigin says takes the place of what is here.")}>It's in Bigin</button>
                </li>
              ))}
              {putBack.contacts.map((p) => (
                <li key={p.id} className="row fit">
                  <Link className="big-link" to={`/people/${p.id}`}>{p.name}</Link>
                  <button className="secondary" disabled={busy} aria-label={`${p.name} is in Bigin`} onClick={() => press("in-bigin", { contact: p.id }, `${p.name} is in Bigin`, "Is this change in Bigin now? What Bigin says takes the place of what is here.")}>It's in Bigin</button>
                </li>
              ))}
            </ul>
          </Check>
        )}
        <Check ok={checks.copy} title="The last copy has read everything">
          {!view.connected ? <p>The app isn't connected to Bigin yet.</p> : !copy.on ? <p>The copy is off.</p> : (
            <>
              <p>{copy.busy ? "It's copying now." : copy.finishedAt ? `The last copy finished ${when(copy.finishedAt)}.` : "Nothing is copied yet."}{copy.readAllAt ? ` Everything was last read ${when(copy.readAllAt)}.` : " Not everything is read yet."}</p>
              {copy.error && <p className="error">{copy.error}</p>}
              {!checks.copy && !copy.busy && <p>It has to have read everything in the last 24 hours, and copied in the last hour.</p>}
            </>
          )}
          <p><Link className="big-link" to="/bigin-copy">Open the copy</Link></p>
        </Check>
        <Check ok={checks.leftOut} title="Nothing is left behind">
          {leftOut.rows.length === 0 ? <p>Every job, visit and contact came across.</p> : (
            <>
              <ul>{leftOut.rows.map((r) => <li key={r.reason}>{many(r.n, ...(LEFT_OUT[r.reason] ?? ["other record", "other records"]))}</li>)}</ul>
              {leftOut.accepted ? <p>You said that these can stay behind. They are in the backup.</p> : (
                <>
                  <p>Put them right in Bigin, and they come across. The copy's screen says which they are.</p>
                  <button className="secondary" disabled={busy} onClick={() => press("leave-out", { words: leftOut.words }, "They stay behind", "Leave these behind? They won't be in the app, only in the backup of Bigin.")}>Leave these behind</button>
                </>
              )}
            </>
          )}
        </Check>
        <Check ok={checks.jobs} title="Somebody went through every open job">
          <p>{jobs.checked} of {many(jobs.total, "open job")} are ticked.</p>
          <p><Link className="big-link" to="/switch/jobs">Go through the open jobs</Link></p>
        </Check>
        <Check ok={checks.number} title="The next job number">
          {number.highest === null ? <p>The app hasn't seen a job number in Bigin yet.</p> : (
            <p>The highest in Bigin is {number.isHere ? <Link to={`/jobs/${jobRef(number.highest)}`}>{jobRef(number.highest)}</Link> : jobRef(number.highest)}, so the first new job here gets {jobRef(number.next)}.{number.own > 0 && ` ${many(number.own, "job that was", "jobs that were")} made here before the switch ${number.own === 1 ? "keeps its" : "keep their"} own number.`}</p>
          )}
        </Check>
      </div>
      <form className="card stack" onSubmit={(e) => { e.preventDefault(); void press("go", { number: typed }, "The switch is made", "Make the switch now? From now on everybody works in this app, and nobody in Bigin."); }}>
        <h2>Make the switch</h2>
        {view.ready ? <p>Everything is ready. Tell everybody to stop working in Bigin first.</p> : <p className="muted">This opens when everything above is ready.</p>}
        <label>
          The highest job number in Bigin, as Bigin shows it
          <input value={typed} disabled={!view.ready || busy} autoComplete="off" placeholder="AR…" onChange={(e) => setTyped(e.target.value)} />
        </label>
        <button disabled={!view.ready || busy || !typed.trim()}>Switch to the app</button>
      </form>
    </Page>
  );
}

const Check = ({ ok, title, children }: { ok: boolean; title: string; children: ReactNode }) => (
  <section className="card stack">
    <h2>{title} <Pill tone={ok ? "good" : "bad"}>{ok ? "Ready" : "Not yet"}</Pill></h2>
    {children}
  </section>
);

interface OpenJob {
  id: string;
  number: number;
  status: string;
  appliance: { type: string; brand: string | null };
  address: string;
  atAddress: string;
  billing: string | null;
  partner: string | null;
  reference: string | null;
  stage: string | null;
  visit: string | null;
  technician: string | null;
  deletedInBigin: boolean;
  checked: boolean;
  by: string | null;
  at: number | null;
}
interface OpenJobs {
  total: number;
  checked: number;
  switched: boolean;
  jobs: OpenJob[];
}

/** For the office: go through every open job before the switch, one by one, at /switch/jobs. */
export function SwitchJobs() {
  const { data, waiting } = useLoad<OpenJobs>("/switch/jobs", "Couldn't load the open jobs.");
  /** What was ticked on this screen since it opened. The order stays as it is, so that nothing jumps. */
  const [here, setHere] = useState<Record<string, boolean>>({});
  const [count, setCount] = useState<{ total: number; checked: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function tick(job: OpenJob, checked: boolean) {
    // Shows at once, because somebody ticks many in a row.
    setHere((h) => ({ ...h, [job.id]: checked }));
    try {
      setCount(await api<{ total: number; checked: number }>("PUT", `/switch/jobs/${job.id}`, { checked }));
      setError(null);
    } catch (err) {
      setHere((h) => ({ ...h, [job.id]: !checked }));
      setError(explain(err, `Couldn't tick ${jobRef(job.number)}.`));
    }
  }

  const back = { to: "/jobs", label: "Jobs" };
  if (!data) return <Page title="Open jobs before the switch" back={back}>{waiting}</Page>;
  return (
    <Page title="Open jobs before the switch" back={back} sub={`${(count ?? data).checked} of ${(count ?? data).total} ticked`}>
      <p>Look at each one: the status, the people, the partner and the next visit. Tick it when all four are right. If something is wrong, put it right in Bigin, and it shows here within 30 minutes.</p>
      <p>A tick goes away by itself when something changes in Bigin afterwards.</p>
      <ErrorText>{error}</ErrorText>
      {data.jobs.length === 0 && <p className="muted">There are no open jobs.</p>}
      <ul className="list">
        {data.jobs.map((j) => (j.id in here ? { ...j, checked: here[j.id]!, by: null, at: null } : j)).map((j) => (
          <li key={j.id} className={`claim${j.checked ? " done" : ""}`}>
            <label className="checkbox"><input type="checkbox" aria-label={`${jobRef(j.number)} is right`} checked={j.checked} onChange={(e) => void tick(j, e.target.checked)} /></label>
            <div>
              <Link to={`/jobs/${jobRef(j.number)}`}><strong>{jobRef(j.number)} {j.atAddress}</strong></Link> <StatusPill status={j.status} />
              <div>{[applianceName(j.appliance), j.address].filter(Boolean).join(", ")}</div>
              <div className="small">
                {j.partner ? `Partner: ${[j.partner, j.reference].filter(Boolean).join(" ")}` : "No partner"}. {j.billing ? `Billing contact: ${j.billing}` : "The same person pays"}.{" "}
                {j.visit ? `Next visit: ${dayLabel(j.visit)}, ${j.technician}` : "No visit planned"}.{j.stage && ` In Bigin: ${j.stage}.`}
              </div>
              {j.status === "To submit to SMEG" && <div className="small">If it is in a claim already, close it after the switch.</div>}
              {j.deletedInBigin && <div className="small"><Pill tone="bad">Deleted in Bigin</Pill> If that was right, close it here after the switch.</div>}
              {!j.checked && j.at !== null && <div className="small"><Pill tone="warn">Changed since</Pill> {j.by} ticked it {when(j.at)}.</div>}
              {j.checked && j.at !== null && <div className="muted small">Ticked by {j.by}, {when(j.at)}</div>}
            </div>
          </li>
        ))}
      </ul>
      {data.total > data.jobs.length && <p className="muted">These are the first {data.jobs.length}. Refresh the page for the next ones.</p>}
    </Page>
  );
}
