import { useEffect, useRef, useState, type ReactNode } from "react";
import { api } from "./api";
import { displayPhone } from "./Contacts";
import { Link } from "./router";
import { ErrorText, explain, Page, useLoad } from "./ui";

interface Run {
  check: boolean;
  everything: boolean;
  companies: number;
  people: number;
  added: number;
  changed: number;
  linked: number;
  same: number;
  skipped: number;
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
type Shared = { value: string; people: { name: string; contactId: string | null }[]; more: number };
interface View {
  connected: boolean;
  on: boolean;
  copied: { companies: number; people: number };
  running: Run | null;
  last: Run | null;
  report: { check: boolean; twoMatches: Rows<Line>; matches: Rows<Line>; numbers: Rows<Line>; noName: Rows<Line>; shared: Rows<Shared> } | null;
}

const ERRORS: Record<string, string> = {
  bigin_not_connected: "The app isn't connected to Bigin yet.",
  check_first: "Do a check first.",
  still_running: "It's still busy. Wait until it has finished.",
  copy_is_on: "The copy is already on.",
};
const when = (ms: number) => new Date(ms).toLocaleString("en-ZA", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Africa/Johannesburg" });
const many = (n: number, one: string, more: string) => `${n} ${n === 1 ? one : more}`;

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
      <ErrorText>{error}</ErrorText>

      {running ? (
        <div className="card stack" role="status">
          <strong>{running.check ? "Checking" : "Copying"}…</strong>
          <p>{many(running.companies, "company", "companies")} and {many(running.people, "person", "people")} read so far.</p>
          {running.lastError && <p className="error">It stopped at {when(running.lastErrorAt!)}: {running.lastError}. It tries again by itself.</p>}
          <p className="muted small">It goes fastest while this screen is open. If you close it, it goes on slowly by itself.</p>
        </div>
      ) : (
        last && <Result run={last} />
      )}

      {on && <p>The copy is on: {many(view.copied.companies, "company", "companies")} and {many(view.copied.people, "person", "people")} are here, and changes in Bigin follow within 30 minutes.</p>}
      {!on && !running && last && <p>If this looks right, start the copy. It adds these people here and keeps them up to date from Bigin.</p>}
      {!on && !running && !last && <p>Do a check first. It reads Bigin and shows what a copy would do, and adds nobody.</p>}

      {view.connected && (
        <div className="row">
          {on ? (
            <>
              <button className="secondary" disabled={busy} onClick={() => press("stop", "Stop the copy? The people who are here stay, but changes in Bigin no longer follow.")}>Stop the copy</button>
              <button className="secondary" disabled={busy || !!running} onClick={() => press("start")}>Read everything again</button>
            </>
          ) : running ? (
            <button className="secondary" disabled={busy} onClick={() => press("stop")}>Stop the check</button>
          ) : (
            <>
              <button className={last ? "secondary" : ""} disabled={busy} onClick={() => press("check")}>{last ? "Check again" : "Check first"}</button>
              {last && <button disabled={busy} onClick={() => press("start", "Start the copy? The people from Bigin are added here.")}>Start the copy</button>}
            </>
          )}
        </div>
      )}

      {report && !running && (
        <>
          <Lines title="Left out, because two people here could be the same one" rows={report.twoMatches} line={(r) => <>{r.name}: {r.detail}</>} />
          <Lines title="Joined to somebody who was here already" rows={report.matches} line={(r) => <>{r.name}: {r.detail}</>} />
          <Lines title="Numbers to check in Bigin" rows={report.numbers} line={(r) => <>{r.name}: {r.detail}</>} />
          <Lines title="No name in Bigin" rows={report.noName} line={(r) => <>{r.name}</>} />
          <Lines
            title="The same number or email more than once"
            rows={report.shared}
            line={(r) => (
              <>
                {r.value.startsWith("+27") ? displayPhone(r.value) : r.value}:{" "}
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

function Result({ run }: { run: Run }) {
  const counts: [string, number][] = [
    ["Companies read", run.companies],
    ["People read", run.people],
    [run.check ? "Would be added" : "Added", run.added],
    [run.check ? "Would be changed" : "Changed", run.changed],
    [run.check ? "Would join somebody who is here" : "Joined somebody who was here", run.linked],
    ["Already the same", run.same],
    ["Left out", run.skipped],
  ];
  return (
    <section className="card">
      <h2>{run.check ? "Check" : "Last copy"} finished {when(run.finishedAt!)}</h2>
      {run.check && <p className="muted">Nothing was added or changed.</p>}
      <dl>{counts.map(([label, n]) => <div className="pair" key={label}><dt>{label}</dt><dd>{n}</dd></div>)}</dl>
    </section>
  );
}

function Lines<T>({ title, rows: { total, rows }, line }: { title: string; rows: Rows<T>; line: (row: T) => ReactNode }) {
  if (total === 0) return null;
  return (
    <details className="card">
      <summary>{title} ({total})</summary>
      <ul>{rows.map((r, i) => <li key={i}>{line(r)}</li>)}</ul>
      {total > rows.length && <p className="muted">These are the first {rows.length}.</p>}
    </details>
  );
}
