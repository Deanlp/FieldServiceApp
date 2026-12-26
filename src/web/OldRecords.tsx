import { useEffect, useRef, useState } from "react";
import { dateInWords } from "../domain/day";
import { jobRef } from "../domain/job-number";
import { namesInZip, personInWords, type PersonFile } from "../domain/person-file";
import { zip } from "../domain/zip";
import { api } from "./api";
import { Link, navigate } from "./router";
import { todayInCapeTown } from "./Schedule";
import { ErrorText, explain, Page, say, useLoad } from "./ui";

interface Years { jobs: number; photos: number; backup: number }
interface View {
  years: Years | null;
  suggested: Years;
  waitsFor: "switch_is_new" | "before_switch" | "backup_running" | null;
  list: {
    id: string; madeAt: number; approvedAt: number | null; stuck: boolean; jobsBefore: string; photosBefore: string;
    total: number; jobs: number; photoJobs: number; photos: number; contacts: number; backup: boolean;
  } | null;
  before: { at: number; by: string; jobs: number; photos: number; contacts: number; backup: boolean }[];
  months: { month: string; jobs: number }[];
  /** After a step: there is more to delete. */
  more?: boolean;
}

const WAITS: Record<string, string> = {
  switch_is_new: "Nothing can be deleted while you can still go back to Bigin, which is two days after the switch.",
  before_switch: "What came from Bigin stays until you have switched. Before that, the copy would bring it back.",
  backup_running: "What came from Bigin stays until its photos and files are all here.",
};
const ERRORS: Record<string, string> = {
  ...WAITS,
  invalid_years: "Enter whole years, from 1 to 30.",
  photos_longer_than_jobs: "Photos go with their job, so they can't be kept longer than jobs.",
  still_deleting: "It's still deleting. Wait until it has finished.",
  years_first: "Say how long to keep things first.",
  changed_meanwhile: "The list has changed since. Look at it again.",
  open_jobs: "They still have an open job. Close it first, or change who is on it.",
  only_a_person: "Only everything about a person can be deleted like this, not about a company.",
};
const when = (ms: number) => new Date(ms).toLocaleString("en-ZA", { day: "numeric", month: "short", year: "numeric", timeZone: "Africa/Johannesburg" });
const date = (iso: string) => dateInWords(iso, todayInCapeTown());
const number = (n: number) => n.toLocaleString("en-ZA").replace(/[\u00a0\u202f,]/g, " ");
const many = (n: number, one: string, more = `${one}s`) => `${number(n)} ${n === 1 ? one : more}`;
const sum = (parts: (string | false)[]) => {
  const all = parts.filter((p): p is string => p !== false);
  return all.length > 1 ? `${all.slice(0, -1).join(", ")} and ${all.at(-1)}` : (all[0] ?? "nothing");
};
const inWords = (x: { jobs: number; photos: number; contacts: number; backup: boolean }) =>
  sum([x.jobs > 0 && many(x.jobs, "job"), x.photos > 0 && many(x.photos, "photo"), x.contacts > 0 && many(x.contacts, "contact"), x.backup && "the backup of Bigin"]);

/** The owner's screen to delete old photos, jobs and contacts, at /old-records (ADR 0031). */
export function OldRecords() {
  const { data: view, setData, reload, waiting } = useLoad<View>("/old-records", "Couldn't load this.");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function act(method: string, path: string, body?: object) {
    try {
      setData(await api<View>(method, `/old-records${path}`, body));
      setError(null);
      return true;
    } catch (err) {
      setError(explain(err, "That didn't work.", ERRORS));
      return false;
    }
  }
  async function press(method: string, path: string, body?: object, done?: string) {
    setBusy(true);
    if (!(await act(method, path, body))) await reload();
    else if (done) say(done);
    setBusy(false);
  }

  // While this screen is open it does one bit after the other. When it is closed, the schedule goes on.
  const deleting = Boolean(view?.list?.approvedAt);
  const here = useRef(true);
  useEffect(() => () => void (here.current = false), []);
  useEffect(() => {
    here.current = true;
    if (!deleting) return;
    const t = setTimeout(async () => {
      if (!(await act("POST", "/step")) && here.current) setData({ ...view! });
    }, view!.list!.stuck || view!.more === false || error ? 20_000 : 200);
    return () => clearTimeout(t);
  }, [view]);

  const back = { to: "/people", label: "People" };
  if (!view) return <Page title="Old records" back={back}>{waiting}</Page>;
  const { list, years } = view;
  return (
    <Page title="Old records" back={back} sub="What is old enough to delete, so that the app doesn't keep people's details longer than needed">
      <ErrorText>{error}</ErrorText>
      {view.waitsFor && <p className="note">{WAITS[view.waitsFor]}</p>}

      {deleting && (
        <div className="card stack" role="status">
          <strong>Deleting…</strong>
          <p>{list!.total === 0 ? "Almost done." : `${many(list!.total, "line")} of the list still to do.`}</p>
          {list!.stuck && <p className="error">It stopped for a moment. It tries again by itself.</p>}
          <p className="muted small">It goes fastest while this screen is open. If you close it, it goes on slowly by itself.</p>
        </div>
      )}

      {years && !deleting && view.waitsFor !== "switch_is_new" && (
        !list ? (
          <section className="card stack">
            <h2>The list</h2>
            <p>The app makes a list in the first night of every month. Nothing is deleted before you approve it.</p>
            <button className="secondary" disabled={busy} onClick={() => press("POST", "/list")}>Make the list now</button>
          </section>
        ) : list.total === 0 ? (
          <section className="card stack">
            <h2>The list of {when(list.madeAt)}</h2>
            <p>Nothing is old enough. The next list is made in the first night of next month.</p>
            <button className="secondary" disabled={busy} onClick={() => press("POST", "/list")}>Make it again</button>
          </section>
        ) : (
          <>
            <section className="card stack">
              <h2>The list of {when(list.madeAt)}</h2>
              <p>Nothing on it is deleted yet. Look through it, and leave out what you still need.</p>
              {list.jobs > 0 && <Records key={`job ${list.id}`} list={list.id} kind="job" title={`Jobs closed before ${date(list.jobsBefore)}`} n={list.jobs} busy={busy} onLeaveOut={(record) => press("POST", "/leave-out", { id: list.id, kind: "job", record }, "It stays")} />}
              {list.photoJobs > 0 && <Records key={`photos ${list.id}`} list={list.id} kind="photos" title={`Photos of jobs closed before ${date(list.photosBefore)}. The jobs stay`} n={list.photoJobs} busy={busy} onLeaveOut={(record) => press("POST", "/leave-out", { id: list.id, kind: "photos", record }, "They stay")} />}
              {list.contacts > 0 && <Records key={`contact ${list.id}`} list={list.id} kind="contact" title="Contacts without a job from then on" n={list.contacts} busy={busy} onLeaveOut={(record) => press("POST", "/leave-out", { id: list.id, kind: "contact", record }, "It stays")} />}
              {list.backup && <p>The full backup of Bigin, with every list and every file that isn't on a job here.</p>}
              <p className="muted small">What you leave out is on the list again next month, for as long as it is that old.</p>
            </section>
            <Approve key={list.id + list.total} what={inWords(list)} busy={busy} onYes={() => press("POST", "/approve", { id: list.id, total: list.total }, "Deleting now")} />
          </>
        )
      )}

      <YearsForm key={JSON.stringify(years)} years={years} suggested={view.suggested} busy={busy || deleting} onSave={(y) => press("PUT", "/years", y, "Saved")} />

      {view.before.length > 0 && (
        <section>
          <h2>Deleted before</h2>
          <ul className="plain">{view.before.map((b) => <li key={b.at}>{when(b.at)}: {inWords(b)}. {b.by} approved it.</li>)}</ul>
        </section>
      )}
      {view.months.length > 0 && (
        <details className="card">
          <summary>How many jobs are deleted, by the month they were closed</summary>
          <ul>{view.months.map((m) => <li key={m.month}>{m.month}: {many(m.jobs, "job")}</li>)}</ul>
        </details>
      )}
    </Page>
  );
}

function YearsForm({ years, suggested, busy, onSave }: { years: Years | null; suggested: Years; busy: boolean; onSave: (y: Years) => void }) {
  const [typed, setTyped] = useState(() => Object.fromEntries(Object.entries(years ?? suggested).map(([k, v]) => [k, String(v)])) as Record<keyof Years, string>);
  const FIELDS: [keyof Years, string][] = [["jobs", "Years to keep a job after it is closed"], ["photos", "Years to keep its photos"], ["backup", "Years to keep the full backup of Bigin"]];
  return (
    <form className="card stack form" onSubmit={(e) => { e.preventDefault(); onSave({ jobs: Number(typed.jobs), photos: Number(typed.photos), backup: Number(typed.backup) }); }}>
      <h2>How long to keep things</h2>
      {!years && <p>These are only suggestions. Ask your accountant first, because some records have to be kept for a number of years. No list is made until you save this.</p>}
      {FIELDS.map(([k, label]) => (
        <label key={k}>
          {label}
          <input type="number" inputMode="numeric" min={1} max={30} required value={typed[k]} onChange={(e) => setTyped({ ...typed, [k]: e.target.value })} />
        </label>
      ))}
      <p className="muted small">A contact goes once it has no job left and wasn't changed for as long as jobs are kept. Quotes, invoices and payments are in Zoho Books, and stay there.</p>
      <button className="secondary" disabled={busy}>Save</button>
    </form>
  );
}

/** Deleting can't be undone, so the owner ticks that they looked, and then presses. */
function Approve({ what, busy, onYes }: { what: string; busy: boolean; onYes: () => void }) {
  const [looked, setLooked] = useState(false);
  return (
    <section className="card stack">
      <h2>Delete what is on the list</h2>
      <p>This deletes {what}. It can't be brought back.</p>
      <label className="checkbox"><input type="checkbox" checked={looked} onChange={(e) => setLooked(e.target.checked)} />I looked through the list</label>
      <button className="secondary danger" disabled={busy || !looked} onClick={onYes}>Delete them for good</button>
    </section>
  );
}

interface Listed { id: string; job: string | null; name: string; what: string; day: string | null; about: boolean; photos: number }

/** One part of the list, which opens when somebody wants to see it. */
function Records({ kind, title, n, busy, onLeaveOut }: { list: string; kind: "job" | "photos" | "contact"; title: string; n: number; busy: boolean; onLeaveOut: (id: string) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{title} ({number(n)})</summary>
      {open && <Pages kind={kind} n={n} busy={busy} onLeaveOut={onLeaveOut} />}
    </details>
  );
}

function Pages({ kind, n, busy, onLeaveOut }: { kind: string; n: number; busy: boolean; onLeaveOut: (id: string) => Promise<void> }) {
  const [page, setPage] = useState(1);
  const { data, reload, waiting } = useLoad<{ more: boolean; records: Listed[] }>(`/old-records/list?kind=${kind}&page=${page}`, "Couldn't load the list.");
  // Leaving one out can take others off the list too.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) first.current = false;
    else void reload();
  }, [n]);
  if (!data) return waiting;
  return (
    <>
      <ul className="list">
        {data.records.map((x) => (
          <li key={x.id} className="row fit">
            <div>
              <Link className="big-link" to={x.job ? `/jobs/${x.job}` : `/people/${x.id}`}>{[x.job, x.name].filter(Boolean).join(" ")}</Link>
              <span className="muted small">{[x.what, x.day && (x.about ? `from about ${date(x.day)}` : `closed ${date(x.day)}`), x.photos > 0 && many(x.photos, "photo")].filter(Boolean).join(", ")}</span>
            </div>
            <button className="secondary" disabled={busy} aria-label={`Leave out ${x.job ?? x.name}`} onClick={() => void onLeaveOut(x.id)}>Leave out</button>
          </li>
        ))}
      </ul>
      {data.records.some((x) => x.about) && <p className="muted small">"About" is the last day on which something happened. Bigin doesn't say when its jobs were closed.</p>}
      {(page > 1 || data.more) && (
        <div className="row fit">
          <button className="secondary" disabled={page === 1} onClick={() => setPage(page - 1)}>Before</button>
          <button className="secondary" disabled={!data.more} onClick={() => setPage(page + 1)}>Next</button>
        </div>
      )}
    </>
  );
}

function download(name: string, file: Blob) {
  const link = Object.assign(document.createElement("a"), { href: URL.createObjectURL(file), download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

/** For a person who asks what the app has about them, or wants it deleted, at /people/:id/everything. Only for the owner. */
export function Everything({ id }: { id: string }) {
  const { data, setData, reload, waiting } = useLoad<PersonFile>(`/contacts/${id}/everything`, "Couldn't load this.");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [sure, setSure] = useState(false);
  const back = { to: `/people/${id}`, label: data?.person.name ?? "Contact" };
  if (!data) return <Page title="Everything about this person" back={back}>{waiting}</Page>;
  const { person, jobs } = data;
  const files = jobs.flatMap((j) => Object.entries(namesInZip(j)).map(([file, name]) => ({ name, address: j.photos.some((p) => p.id === file) ? `/api/photos/${file}` : `/api/jobs/${j.id}/files/${file}` })));
  const open = jobs.filter((j) => j.status !== "Closed");
  const shared = jobs.filter((j) => !(j.isAtAddress && j.pays));

  async function save() {
    setError(null);
    const parts: Record<string, Uint8Array> = { "details.txt": new TextEncoder().encode(`\ufeff${personInWords(data!, todayInCapeTown())}`) };
    try {
      for (const [i, f] of files.entries()) {
        setBusy(`Getting photo or file ${i + 1} of ${files.length}`);
        const res = await fetch(f.address);
        if (!res.ok) throw new Error();
        parts[f.name] = new Uint8Array(await res.arrayBuffer());
      }
      download(`details-${todayInCapeTown()}.zip`, new Blob([zip(parts)], { type: "application/zip" }));
      say("Saved on this device");
    } catch {
      setError("Couldn't get all of the photos and files. Try again.");
    }
    setBusy(null);
  }

  async function remove() {
    if (!confirm(`Delete ${person.name}${jobs.length ? ` and ${many(jobs.length, "job")}` : ""} for good? It can't be brought back.`)) return;
    setError(null);
    try {
      for (let left = jobs.length; ; ) {
        setBusy(left > 0 ? `Deleting. ${many(left, "job")} still to go` : "Deleting the contact");
        const done = await api<{ left: number; gone: boolean }>("DELETE", `/contacts/${id}/everything`, { jobs: left });
        if (done.gone) break;
        left = done.left;
      }
      say(`${person.name} is deleted`);
      navigate("/people", { replace: true });
    } catch (err) {
      setError(explain(err, "Couldn't delete all of it. Press Delete again to go on.", ERRORS));
      setBusy(null);
      setSure(false);
      setData(null as unknown as PersonFile);
      await reload();
    }
  }

  return (
    <Page title="Everything about this person" tab="Everything about a person" sub={person.name} back={back}>
      <ErrorText>{error}</ErrorText>
      {busy && <p className="note" role="status">{busy}…</p>}
      <section className="card stack">
        <h2>What there is</h2>
        <p>{sum(["The contact", jobs.length > 0 && many(jobs.length, "job"), data.messages.length > 0 && many(data.messages.length, "message"), files.length > 0 && many(files.length, "photo or file", "photos or files")])}.</p>
        {jobs.length > 0 && <p>{jobs.map((j, i) => <span key={j.id}>{i > 0 && ", "}<Link to={`/jobs/${jobRef(j.number)}`}>{jobRef(j.number)}</Link></span>)}</p>}
      </section>
      <section className="card stack">
        <h2>Give it to them</h2>
        <p>You get a zip with a text file and the photos. Read it through before you send it, and take out what is about somebody else.</p>
        <button className="secondary" disabled={busy !== null} onClick={save}>Save it on this device</button>
      </section>
      <section className="card stack">
        <h2>Delete it</h2>
        <p>This deletes the contact and every job they are on, with its visits, messages and photos. It can't be brought back.</p>
        {shared.length > 0 && <p className="note">{shared.length === jobs.length ? "Somebody else is on " : "Somebody else is also on "}{shared.map((j) => jobRef(j.number)).join(", ")}. Deleting takes {shared.length === 1 ? "that job" : "those jobs"} away for them too. To keep one, change who is on it first.</p>}
        {open.length > 0 && <p className="note">{sum(open.map((j) => jobRef(j.number)))} {open.length === 1 ? "is" : "are"} still open. Close {open.length === 1 ? "it" : "them"} first.</p>}
        <ul>
          <li>Keep what the law makes you keep. Ask your accountant when you aren't sure.</li>
          <li>Quotes, invoices and payments in Zoho Books stay there.</li>
          <li>Staff may still have chats with them in WhatsApp.</li>
          {data.inBackup && <li>The full backup of Bigin can still hold them. It goes as a whole, when it is old enough.</li>}
          <li>What somebody typed about them on another job can't all be found.</li>
        </ul>
        <label className="checkbox"><input type="checkbox" checked={sure} disabled={busy !== null || open.length > 0} onChange={(e) => setSure(e.target.checked)} />They asked for this, and nothing here has to be kept</label>
        <button className="secondary danger" disabled={!sure || busy !== null} onClick={remove}>Delete everything about them</button>
      </section>
    </Page>
  );
}
