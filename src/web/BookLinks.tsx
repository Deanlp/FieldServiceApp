import { useEffect, useRef, useState } from "react";
import type { NoLink } from "../domain/book-link";
import { type Listed, listFile, WHY } from "../domain/book-list";
import { BOOK_KINDS, type BookKind } from "../domain/book-number";
import { dateInWords } from "../domain/day";
import { jobRef } from "../domain/job-number";
import { api, putFile } from "./api";
import { Link } from "./router";
import { todayInCapeTown } from "./Schedule";
import { ErrorText, explain, Page, say, useLoad } from "./ui";

interface View {
  connected: boolean;
  /** The file of the last run that saved. */
  list: { savedAt: number; documents: number; matched: number } | null;
}
type Answer = { more: boolean; added: number; unsure: number; documents: Listed[] } | { stopped: string };

/** Everything that was read, by kind and Zoho's id: a document can come twice when somebody makes a new one meanwhile. */
interface Run {
  /** False for a trial, which saves nothing. */
  saves: boolean;
  docs: Map<string, Listed>;
  /** The page to ask for next, or null when all of them are read. */
  at: { kind: number; page: number } | null;
  unsure: number;
  added: number;
  state: "reading" | "stopped" | "done";
}

const ERRORS = { not_connected: "The app isn't connected to Zoho Books yet." };
const PLURAL: Record<BookKind, string> = { Quote: "Quotes", Invoice: "Invoices", "Purchase order": "Purchase orders" };
const SHOWN = 200;

/** The owner's screen that puts the numbers of quotes, invoices and purchase orders on their jobs, at /zoho-books (ADR 0028). */
export function BookLinks() {
  const { data: view, waiting, reload } = useLoad<View>("/books-links", "Couldn't load this.");
  const [run, setRun] = useState<Run | null>(null);
  const [error, setError] = useState<string | null>(null);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => void (here.current = false);
  }, []);

  /** Reads on from where the run is, one page after the other. */
  async function read(from: Run) {
    let now: Run = { ...from, state: "reading" };
    setError(null);
    setRun(now);
    try {
      while (now.at && here.current) {
        const { kind, page } = now.at;
        const got = await api<Answer>("POST", "/books-links/page", { kind: BOOK_KINDS[kind], page, save: now.saves });
        if ("stopped" in got) throw new Stopped(got.stopped);
        const docs = new Map(now.docs);
        for (const d of got.documents) docs.set(`${kind} ${d.id}`, d);
        const next = got.more ? { kind, page: page + 1 } : kind + 1 < BOOK_KINDS.length ? { kind: kind + 1, page: 1 } : null;
        now = { ...now, docs, at: next, unsure: now.unsure + got.unsure, added: now.added + got.added };
        setRun(now);
      }
      if (!here.current) return;
      if (now.saves) {
        const all = [...now.docs.values()];
        await putFile(`/books-links/list.xlsx?documents=${all.length}&matched=${all.filter((d) => d.job !== null).length}`, excel(all));
        say("The numbers are on their jobs");
        void reload();
      }
      setRun({ ...now, state: "done" });
    } catch (err) {
      setError(err instanceof Stopped ? `It stopped. ${err.message}` : explain(err, "It stopped.", ERRORS));
      setRun({ ...now, state: "stopped" });
    }
  }
  const start = (saves: boolean) => read({ saves, docs: new Map(), at: { kind: 0, page: 1 }, unsure: 0, added: 0, state: "reading" });

  const back = { to: "/jobs", label: "Jobs" };
  if (!view) return <Page title="Numbers from Zoho Books" back={back}>{waiting}</Page>;
  const docs = run ? [...run.docs.values()] : [];
  const reading = run?.state === "reading";
  const tried = run?.state === "done" && !run.saves;
  return (
    <Page title="Numbers from Zoho Books" back={back} sub="Zoho Books stays as it is: the app only reads it">
      {!view.connected && <p className="note">The app isn't connected to Zoho Books yet.</p>}
      {view.list && (
        <p>
          Last saved on {dateInWords(new Date(view.list.savedAt + 2 * 3_600_000).toISOString().slice(0, 10), todayInCapeTown())}: {view.list.matched} of {view.list.documents} are on a job.{" "}
          <a href="/api/books-links/list.xlsx" download>Download the full list for Excel</a>
        </p>
      )}
      {!run && <p>Do a trial first. It reads every quote, invoice and purchase order, shows which job each belongs to, and saves nothing.</p>}
      {run && (
        <section className="card" role="status">
          <h2>{reading ? (run.saves ? "Saving…" : "Reading…") : run.state === "stopped" ? "Stopped before the end" : run.saves ? "Saved" : "The trial is done"}</h2>
          {!run.saves && <p className="muted">Nothing is saved.</p>}
          <dl>
            {BOOK_KINDS.map((kind) => <Count key={kind} label={`${PLURAL[kind]} read`} n={docs.filter((d) => d.kind === kind).length} />)}
            <Count label="Job found by the link to Bigin" n={docs.filter((d) => d.job !== null && d.by === "bigin").length} />
            <Count label="Job found by the AR number" n={docs.filter((d) => d.job !== null && d.by === "number").length} />
            <Count label="Left out" n={docs.filter((d) => d.job === null).length} />
            {run.saves && <Count label="New on a job" n={run.added} />}
          </dl>
        </section>
      )}
      <ErrorText>{error}</ErrorText>
      {tried && run.unsure > 0 && (
        <p className="note">For {run.unsure} quotes and invoices, Zoho Books didn't say whether they are linked to a job in Bigin. The app has to ask for them another way first, so don't save yet.</p>
      )}
      {view.connected && !reading && (
        <div className="row fit">
          {run?.state === "stopped" && <button onClick={() => read(run)}>Go on</button>}
          {tried && run.unsure === 0 && docs.length > 0 && (
            <button onClick={() => confirm("Put these numbers on their jobs? Nothing changes in Zoho Books.") && start(true)}>Put the numbers on the jobs</button>
          )}
          <button className={run ? "secondary" : ""} onClick={() => start(false)}>{run ? "Do a trial again" : "Do a trial"}</button>
          {tried && docs.length > 0 && <button className="secondary" onClick={() => download(excel(docs))}>Download this trial for Excel</button>}
        </div>
      )}
      {run && !reading && (Object.keys(WHY) as NoLink[]).map((why) => <LeftOut key={why} title={WHY[why]} docs={docs.filter((d) => d.job === null && d.why === why)} />)}
      {run && !reading && <Found docs={docs.filter((d) => d.job !== null)} />}
    </Page>
  );
}

/** Zoho Books said no, or nothing. The message is Zoho's own. */
class Stopped extends Error {}

const excel = (docs: Listed[]) => new Blob([listFile(docs)], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
/** Hands a file over without sending it anywhere. */
function download(file: Blob) {
  const link = Object.assign(document.createElement("a"), { href: URL.createObjectURL(file), download: `zoho-books-trial-${todayInCapeTown()}.xlsx` });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

const Count = ({ label, n }: { label: string; n: number }) => <div className="pair"><dt>{label}</dt><dd>{n}</dd></div>;
const about = (d: Listed) => [d.number, d.date && dateInWords(d.date, todayInCapeTown())].filter(Boolean).join(", ");
const More = ({ total }: { total: number }) => (total > SHOWN ? <p className="muted">These are the first {SHOWN}.</p> : null);

function LeftOut({ title, docs }: { title: string; docs: Listed[] }) {
  if (docs.length === 0) return null;
  return (
    <details className="card">
      <summary>Left out: {title} ({docs.length})</summary>
      <ul>{docs.slice(0, SHOWN).map((d) => <li key={`${d.kind} ${d.id}`}>{d.kind} {about(d)}{d.job === null && d.detail && `. ${d.detail}`}</li>)}</ul>
      <More total={docs.length} />
    </details>
  );
}

function Found({ docs }: { docs: Listed[] }) {
  if (docs.length === 0) return null;
  return (
    <details className="card">
      <summary>On a job ({docs.length})</summary>
      <ul>{docs.slice(0, SHOWN).map((d) => <li key={`${d.kind} ${d.id}`}>{d.kind} {about(d)}: <Link to={`/jobs/${jobRef(d.job!)}`}>{jobRef(d.job!)}</Link></li>)}</ul>
      <More total={docs.length} />
    </details>
  );
}
