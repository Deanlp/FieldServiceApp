import { useEffect, useRef, useState } from "react";
import { sizeInWords } from "../domain/storage-cost";
import { api } from "./api";
import { ErrorText, explain, Page, useLoad } from "./ui";

interface View {
  connected: boolean;
  jobsCopied: boolean;
  state: "new" | "counting" | "counted" | "saving" | "stopped" | "done";
  step: string | null;
  countedAt: number | null;
  finishedAt: number | null;
  lastError: string | null;
  lastErrorAt: number | null;
  files: { all: number; bytes: number; saved: number; waiting: number; failed: number; photos: number };
  /** Dollars a month. */
  cost: number;
  lists: { name: string; inBigin: number | null; saved: number; bytes: number }[];
  failures: { name: string; on: string | null; problem: string; at: number }[];
  /** Bigin is still making a list, so there is no use in asking again at once. */
  waiting?: boolean;
}

const ERRORS: Record<string, string> = {
  bigin_not_connected: "The app isn't connected to Bigin yet.",
  still_running: "It's still busy. Wait until it has finished.",
  count_first: "Count the files first.",
  copy_jobs_first: "Copy the jobs from Bigin first, so that the photos have a job to go on.",
};
/** What Bigin's screen calls each kind of record. */
const CALLED: Record<string, string> = { Accounts: "Companies", Pipelines: "Jobs", Events: "Visits" };
const called = (name: string) => CALLED[name] ?? name;
const BUSY_WITH: Record<string, string> = { Count: "Counting the files", Files: "Copying the files", List: "Writing the list of files" };
const when = (ms: number) => new Date(ms).toLocaleString("en-ZA", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Africa/Johannesburg" });
const number = (n: number) => n.toLocaleString("en-ZA").replace(/[\u00a0\u202f,]/g, " ");

/** The owner's screen to bring the photos in Bigin across and save a full backup of it, at /bigin-backup (ADR 0029). */
export function BiginBackup() {
  const { data: view, setData, waiting } = useLoad<View>("/bigin-backup", "Couldn't load this.");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function act(action: "count" | "step" | "start" | "stop" | "retry") {
    try {
      setData(await api<View>("POST", `/bigin-backup/${action}`));
      setError(null);
      return true;
    } catch (err) {
      setError(explain(err, "That didn't work.", ERRORS));
      return false;
    }
  }
  async function press(action: "count" | "start" | "stop" | "retry", question?: string) {
    if (question && !confirm(question)) return;
    setBusy(true);
    await act(action);
    setBusy(false);
  }

  // While this screen is open it asks for one step after the other. When it is closed, the schedule goes on.
  const running = view?.state === "counting" || view?.state === "saving";
  const here = useRef(true);
  useEffect(() => () => void (here.current = false), []);
  useEffect(() => {
    here.current = true;
    if (!running) return;
    const t = setTimeout(async () => {
      if (!(await act("step")) && here.current) setData({ ...view! }); // tries again after a pause
    }, view!.lastError || error ? 20_000 : view!.waiting ? 5_000 : 200);
    return () => clearTimeout(t);
  }, [view]);

  const back = { to: "/people", label: "People" };
  if (!view) return <Page title="Photos and backup of Bigin" back={back}>{waiting}</Page>;
  const { state, files, lists } = view;
  const done = files.saved + files.failed;
  return (
    <Page title="Photos and backup of Bigin" back={back} sub="Bigin stays as it is: the app only reads it">
      {!view.connected && <p className="note">The app isn't connected to Bigin yet.</p>}
      <ErrorText>{error}</ErrorText>

      {state === "new" && <p>Count the files first. That shows how much there is and what it costs to keep, and copies nothing.</p>}

      {running && (
        <div className="card stack" role="status">
          <strong>{BUSY_WITH[view.step!] ?? `Saving a list: ${called(view.step!).toLowerCase()}`}…</strong>
          {state === "counting" ? <p>{number(files.all)} files so far, {sizeInWords(files.bytes)}.</p> : <p>{number(done)} of {number(files.all)} files are done.</p>}
          {view.step === "Files" && <progress max={files.all} value={done} aria-label="Files that are done" />}
          {view.lastError && <p className="error">It stopped at {when(view.lastErrorAt!)}: {view.lastError}. It tries again by itself.</p>}
          <p className="muted small">It goes fastest while this screen is open. If you close it, it goes on slowly by itself.</p>
        </div>
      )}

      {!running && state !== "new" && (
        <section className="card">
          <h2>{state === "done" ? `Saved ${when(view.finishedAt!)}` : state === "stopped" ? "Stopped before the end" : `Counted ${when(view.countedAt!)}`}</h2>
          {state === "counted" && done === 0 && <p className="muted">Nothing is copied yet.</p>}
          <dl>
            <Pair label="Files in Bigin" value={number(files.all)} />
            <Pair label="Size" value={sizeInWords(files.bytes)} />
            {state !== "counted" || done > 0 ? (
              <>
                <Pair label="Saved here" value={number(files.saved)} />
                <Pair label="Photos on a job" value={number(files.photos)} />
                {files.waiting > 0 && <Pair label="Still to copy" value={number(files.waiting)} />}
                <Pair label="Failed" value={number(files.failed)} />
              </>
            ) : null}
            <Pair label="To keep it all" value={view.cost === 0 ? "Nothing a month" : `About $${view.cost.toFixed(2)} a month`} />
          </dl>
          <p className="muted small">That is Cloudflare's price from 15 March 2027, read on 26 December 2026, with the photos that are here already. The first 10 GB are free.</p>
        </section>
      )}

      {state === "counted" && !view.jobsCopied && <p className="note">{ERRORS.copy_jobs_first}</p>}
      {view.connected && (
        <div className="row fit">
          {state === "counted" && view.jobsCopied && (
            <button disabled={busy} onClick={() => press("start", `Copy ${number(files.waiting)} files and a list of everything in Bigin? ${view.cost === 0 ? "It costs nothing to keep." : `Keeping it costs about $${view.cost.toFixed(2)} a month at Cloudflare.`}`)}>Copy the files and save the backup</button>
          )}
          {state === "stopped" && <button disabled={busy} onClick={() => press("start")}>Go on</button>}
          {running && <button className="secondary" disabled={busy} onClick={() => press("stop")}>Stop for now</button>}
          {state === "done" && files.failed > 0 && <button className="secondary" disabled={busy} onClick={() => press("retry")}>Try the failed files again</button>}
          {!running && state !== "stopped" && <button className={state === "new" ? "" : "secondary"} disabled={busy} onClick={() => press("count")}>{state === "new" ? "Count the files" : "Count again"}</button>}
        </div>
      )}

      {lists.length > 0 && (
        <section>
          <h2>Lists you can download</h2>
          <ul className="plain">
            {lists.map((l) => (
              <li key={l.name}>
                <a href={`/api/bigin-backup/lists/${l.name}`} download>{called(l.name.replace(/\.\w+$/, ""))}</a>: {l.inBigin === null ? number(l.saved) : `${number(l.saved)} of ${number(l.inBigin)}`} saved{l.inBigin !== null && l.inBigin !== l.saved && l.name !== "Files.csv" && ". Bigin gives another number, so save it again"}
              </li>
            ))}
          </ul>
        </section>
      )}

      {files.failed > 0 && (
        <details className="card">
          <summary>Files that failed ({number(files.failed)})</summary>
          <ul>{view.failures.map((f, i) => <li key={i}>{f.name}{f.on && `, on ${ON[f.on] ?? "a record"}`}{f.at > 0 && `, ${when(f.at)}`}: {f.problem}</li>)}</ul>
          {files.failed > view.failures.length && <p className="muted">These are the first {view.failures.length}. All of them are in the list of files.</p>}
        </details>
      )}
    </Page>
  );
}

const ON: Record<string, string> = { Contacts: "a contact", Accounts: "a company", Pipelines: "a job", Events: "a visit", Tasks: "a task", Calls: "a call", Products: "a product", Notes: "a note" };
const Pair = ({ label, value }: { label: string; value: string }) => <div className="pair"><dt>{label}</dt><dd>{value}</dd></div>;
