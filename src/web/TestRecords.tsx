import { useState } from "react";
import { jobRef } from "../domain/job-number";
import { api } from "./api";
import { Link } from "./router";
import { ErrorText, explain, Page, say, useLoad } from "./ui";

interface View {
  closed: "cleared" | "bigin" | "books" | "too_many" | null;
  cleared: { at: number; by: string; jobs: number; contacts: number; photos: number } | null;
  jobs: { number: number; name: string; what: string }[];
  contacts: { id: string; name: string; company: boolean }[];
  photos: number;
  todos: number;
  messages: number;
  seen: string | null;
}

const CLOSED = {
  cleared: "The test records are cleared. Everything in the app counts as real now, so this can't be done again.",
  bigin: "Records from Bigin are here, so nothing can be cleared any more.",
  books: "Something here is linked to Zoho Books, so nothing can be cleared any more.",
  too_many: "There is more here than a few test records, so nothing can be cleared.",
};
const ERRORS: Record<string, string> = {
  ...Object.fromEntries(Object.entries(CLOSED).map(([k, v]) => [`closed_${k}`, v])),
  changed_meanwhile: "Something was added or changed in the meantime, so nothing is cleared. Look at the list again.",
  nothing_to_clear: "There is nothing to clear.",
};
const many = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;
const when = (ms: number) => new Date(ms).toLocaleString("en-ZA", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Africa/Johannesburg" });

/** The owner's screen to clear what was made while trying the app out, at /test-records (ADR 0032). */
export function TestRecords() {
  const { data, setData, reload, waiting } = useLoad<View>("/test-records", "Couldn't load this.");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sure, setSure] = useState(false);
  const back = { to: "/settings", label: "Settings" };
  if (!data) return <Page title="Clear the test records" back={back}>{waiting}</Page>;
  const { jobs, contacts } = data;
  const nothing = jobs.length + contacts.length + data.todos === 0;

  async function clear() {
    if (!confirm(`Delete ${many(jobs.length, "job")} and ${many(contacts.length, "contact")} for good? You can do this only once, and it can't be undone.`)) return;
    setBusy(true);
    setError(null);
    try {
      setData(await api<View>("POST", "/test-records/clear", { seen: data!.seen, allMadeUp: sure }));
      say("The test records are cleared");
    } catch (err) {
      setError(explain(err, "Couldn't clear them. Press the button again.", ERRORS));
      setSure(false);
      await reload();
    }
    setBusy(false);
  }

  return (
    <Page title="Clear the test records" back={back} sub="Once, when you have finished trying the app out and before real clients go in">
      <ErrorText>{error}</ErrorText>
      {data.closed && <p className={data.closed === "cleared" ? "note good" : "note"}>{CLOSED[data.closed]}</p>}
      {data.cleared && <p>{data.cleared.by} cleared {many(data.cleared.jobs, "job")}, {many(data.cleared.contacts, "contact")} and {many(data.cleared.photos, "photo")} on {when(data.cleared.at)}.</p>}
      {!data.closed && nothing && <p>There are no jobs, contacts or to-dos yet, so there is nothing to clear.</p>}
      {!data.closed && !nothing && (
        <>
          <section className="card stack">
            <h2>What goes</h2>
            <p>Every job and contact in the app, with their visits, parts, {many(data.messages, "message")}, {many(data.todos, "to-do")} and {many(data.photos, "photo")}. Look through the names first: the app can't tell a real client from a made-up one.</p>
            {jobs.length > 0 && <h3>{many(jobs.length, "job")}</h3>}
            {jobs.length > 0 && <ul className="plain">{jobs.map((j) => <li key={j.number}><Link to={`/jobs/${jobRef(j.number)}`}>{jobRef(j.number)}</Link> {j.name}, {j.what}</li>)}</ul>}
            {contacts.length > 0 && <h3>{many(contacts.length, "contact")}</h3>}
            {contacts.length > 0 && <ul className="plain">{contacts.map((c) => <li key={c.id}><Link to={`/people/${c.id}`}>{c.name}</Link>{c.company && ", company"}</li>)}</ul>}
          </section>
          <section className="card stack">
            <h2>What stays</h2>
            <p>Logins, partners, the fee and the wording of the messages. The next job gets number AR90001 again.</p>
          </section>
          <section className="card stack">
            <h2>Clear them</h2>
            <p>You can do this only once. From then on everything in the app counts as real, and this button is gone.</p>
            <label className="checkbox"><input type="checkbox" checked={sure} disabled={busy} onChange={(e) => setSure(e.target.checked)} />I looked at every name, and all of them are made up</label>
            <button className="secondary danger" disabled={!sure || busy} onClick={clear}>{busy ? "Clearing…" : "Delete all of it for good"}</button>
          </section>
        </>
      )}
    </Page>
  );
}
