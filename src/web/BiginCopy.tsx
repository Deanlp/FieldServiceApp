import { useEffect, useRef, useState, type ReactNode } from "react";
import { api } from "./api";
import { displayPhone } from "../domain/phone";
import { Link } from "./router";
import { dayLabel } from "./Schedule";
import { ErrorText, explain, Page, useLoad } from "./ui";

interface Run {
  check: boolean;
  everything: boolean;
  companies: number;
  people: number;
  jobs: number;
  visits: number;
  added: number;
  changed: number;
  linked: number;
  same: number;
  skipped: number;
  removed: number;
  startedAt: number;
  finishedAt: number | null;
  lastError: string | null;
  lastErrorAt: number | null;
}
interface Rows<T> {
  total: number;
  rows: T[];
}
type Line = { name: string; company: boolean; detail: string };
type Word = { word: string; count: number };
type Shared = { value: string; people: { name: string; contactId: string | null }[]; more: number };
interface View {
  connected: boolean;
  /** The business works in the app now, so nothing is copied any more. */
  switched: boolean;
  on: boolean;
  copied: { companies: number; people: number; jobs: number; visits: number };
  running: Run | null;
  last: Run | null;
  report: {
    check: boolean; twoMatches: Rows<Line>; matches: Rows<Line>; numbers: Rows<Line>; noName: Rows<Line>; shared: Rows<Shared>;
    noJobNumber: Rows<Line>; numberTwice: Rows<Line>; noContact: Rows<Line>; unknownStage: Rows<Word>; unknownPartner: Rows<Word>;
    jobDeleted: Rows<Line>; noJob: Rows<Line>; unknownTechnician: Rows<Word>;
  } | null;
  /** There are jobs or contacts that were made here, and could still be cleared. */
  testRecords: boolean;
}

const ERRORS: Record<string, string> = {
  bigin_not_connected: "The app isn't connected to Bigin yet.",
  check_first: "Do a check first.",
  still_running: "It's still busy. Wait until it has finished.",
  copy_is_on: "The copy is already on.",
  already_switched: "You work in the app now, so nothing is copied from Bigin any more.",
};
const when = (ms: number) => new Date(ms).toLocaleString("en-ZA", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Africa/Johannesburg" });
const many = (n: number, one: string, more: string) => `${n} ${n === 1 ? one : more}`;
const all = (n: { companies: number; people: number; jobs: number; visits: number }) =>
  `${many(n.companies, "company", "companies")}, ${many(n.people, "person", "people")}, ${many(n.jobs, "job", "jobs")} and ${many(n.visits, "visit", "visits")}`;

/** The owner's screen to check, start and follow the copy from Bigin, at /bigin-copy (ADR 0015). */
export function BiginCopy() {
  const { data: view, setData, waiting } = useLoad<View>("/bigin-copy", "Couldn't load the copy from Bigin.");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function act(action: "check" | "step" | "start" | "stop") {
    try {
      setData(await api<View>("POST", `/bigin-copy/${action}`));
      setError(null);
      return true;
    } catch (err) {
      setError(explain(err, "That didn't work.", ERRORS));
      return false;
    }
  }
  async function press(action: "check" | "start" | "stop", question?: string) {
    if (question && !confirm(question)) return;
    setBusy(true);
    await act(action);
    setBusy(false);
  }

  // While this screen is open it asks for one page after the other. When it is closed, the schedule goes on.
  const running = view?.running ?? null;
  const here = useRef(true);
  useEffect(() => () => void (here.current = false), []);
  useEffect(() => {
    here.current = true;
    if (!running) return;
    const t = setTimeout(async () => {
      if (!(await act("step")) && here.current) setData({ ...view! }); // tries again after a pause
    }, running.lastError || error ? 20_000 : 200);
    return () => clearTimeout(t);
  }, [view]);

  const back = { to: "/people", label: "People" };
  if (!view) return <Page title="Copy from Bigin" back={back}>{waiting}</Page>;
  const { on, last, report } = view;
  return (
    <Page title="Copy from Bigin" back={back} sub="Bigin stays as it is: the app only reads it">
      {!view.connected && <p className="note">The app isn't connected to Bigin yet.</p>}
      {view.switched && <p className="note good">{ERRORS.already_switched}</p>}
      <ErrorText>{error}</ErrorText>
      {view.testRecords && <p className="note">There are jobs or contacts here that were made in the app. If they are test records, <Link to="/test-records">clear them</Link> before you start the copy. After that it can't be done any more.</p>}

      {running ? (
        <div className="card stack" role="status">
          <strong>{running.check ? "Checking" : "Copying"}…</strong>
          <p>{all(running)} read so far.</p>
          {running.lastError && <p className="error">It stopped at {when(running.lastErrorAt!)}: {running.lastError}. It tries again by itself.</p>}
          <p className="muted small">It goes fastest while this screen is open. If you close it, it goes on slowly by itself.</p>
        </div>
      ) : (
        last && <Result run={last} />
      )}

      {on && <p>The copy is on: {all(view.copied)} are here, and changes in Bigin follow within 30 minutes.</p>}
      {!on && !view.switched && !running && last && <p>If this looks right, start the copy. It adds these people, jobs and visits here and keeps them up to date from Bigin.</p>}
      {!on && !view.switched && !running && !last && <p>Do a check first. It reads Bigin and shows what a copy would do, and adds nothing.</p>}

      {view.connected && !view.switched && (
        <div className="row">
          {on ? (
            <>
              <button className="secondary" disabled={busy} onClick={() => press("stop", "Stop the copy? What is here stays, but changes in Bigin no longer follow.")}>Stop the copy</button>
              <button className="secondary" disabled={busy || !!running} onClick={() => press("start")}>Read everything again</button>
            </>
          ) : running ? (
            <button className="secondary" disabled={busy} onClick={() => press("stop")}>Stop the check</button>
          ) : (
            <>
              <button className={last ? "secondary" : ""} disabled={busy} onClick={() => press("check")}>{last ? "Check again" : "Check first"}</button>
              {last && <button disabled={busy} onClick={() => press("start", "Start the copy? The people, jobs and visits from Bigin are added here.")}>Start the copy</button>}
            </>
          )}
        </div>
      )}

      {report && !running && (
        <>
          {last!.skipped > 0 && <p>Some records are left out, and the lists below say why. Put them right in Bigin, then press {on ? "Read everything again" : "Check again"}.</p>}
          <Lines title="Jobs left out: no job number" rows={report.noJobNumber} line={(r) => <>{r.name}</>} />
          <Lines title="Jobs left out: another job has the number" rows={report.numberTwice} line={(r) => <>{r.name}: {r.detail}</>} />
          <Lines title="Jobs left out: no contact, or a contact that was left out" rows={report.noContact} line={(r) => <>{r.name}{r.detail && `: ${r.detail}`}</>} />
          <Lines title="Jobs left out: a stage that the app doesn't know" rows={report.unknownStage} line={byWord("job", "jobs")} />
          <Lines title="Visits left out: not on a job that is here" rows={report.noJob} line={(r) => <>{r.name}, {/^\d/.test(r.detail) ? dayLabel(r.detail) : r.detail}</>} />
          <Lines title="Partners that the app doesn't know, so these jobs show no partner. Add them under Settings" rows={report.unknownPartner} line={byWord("job", "jobs")} />
          <Lines title="Visits by somebody without a login here, kept under their name" rows={report.unknownTechnician} line={byWord("visit", "visits")} />
          <Lines title="Jobs deleted in Bigin that are still here" rows={report.jobDeleted} line={(r) => <><Link to={`/jobs/${r.name}`}>{r.name}</Link>, {r.detail.toLowerCase()}</>} />
          <Lines title="People left out, because two here could be the same one" rows={report.twoMatches} line={(r) => <>{r.name}: {r.detail}</>} />
          <Lines title="Joined to somebody who was here already" rows={report.matches} line={(r) => <>{r.name}: {r.detail}</>} />
          <Lines title="Numbers to check in Bigin" rows={report.numbers} line={(r) => <>{r.name}: {r.detail}</>} />
          <Lines title="No name in Bigin" rows={report.noName} line={(r) => <>{r.name}</>} />
          <Lines
            title="The same number or email more than once"
            rows={report.shared}
            line={(r) => (
              <>
                {displayPhone(r.value)}:{" "}
                {r.people.map((p, i) => <span key={i}>{i > 0 && ", "}{p.contactId ? <Link to={`/people/${p.contactId}`}>{p.name}</Link> : p.name}</span>)}
                {r.more > 0 && ` and ${r.more} more`}
              </>
            )}
          />
        </>
      )}
    </Page>
  );
}

const byWord = (one: string, more: string) => (r: Word) => <>{r.word}: {many(r.count, one, more)}</>;

function Result({ run }: { run: Run }) {
  const counts: [string, number][] = [
    ["Companies read", run.companies],
    ["People read", run.people],
    ["Jobs read", run.jobs],
    ["Visits read", run.visits],
    [run.check ? "Would be added" : "Added", run.added],
    [run.check ? "Would be changed" : "Changed", run.changed],
    [run.check ? "Would join somebody who is here" : "Joined somebody who was here", run.linked],
    ["Already the same", run.same],
    ["Left out", run.skipped],
    ...(run.removed > 0 ? ([["Visits deleted in Bigin", run.removed]] as [string, number][]) : []),
  ];
  return (
    <section className="card">
      <h2>{run.check ? "Check" : "Last copy"} finished {when(run.finishedAt!)}</h2>
      {run.check && <p className="muted">Nothing was added or changed.</p>}
      {run.lastError && <p className="error">It couldn't read what was deleted in Bigin: {run.lastError}. Everything else is copied.</p>}
      <dl>{counts.map(([label, n]) => <div className="pair" key={label}><dt>{label}</dt><dd>{n}</dd></div>)}</dl>
    </section>
  );
}

function Lines<T extends object>({ title, rows: { total, rows }, line }: { title: string; rows: Rows<T>; line: (row: T) => ReactNode }) {
  if (total === 0) return null;
  const shown = rows.reduce((n, r) => n + ("count" in r ? Number(r.count) : 1), 0);
  return (
    <details className="card">
      <summary>{title} ({total})</summary>
      <ul>{rows.map((r, i) => <li key={i}>{line(r)}</li>)}</ul>
      {total > shown && <p className="muted">These are the first {rows.length}.</p>}
    </details>
  );
}
