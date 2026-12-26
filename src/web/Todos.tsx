import { useState, type FormEvent } from "react";
import { jobRef } from "../domain/job-number";
import { api, type Role } from "./api";
import { ERRORS as JOB_ERRORS } from "./JobEdit";
import type { Job } from "./Jobs";
import { Link } from "./router";
import { dayLabel, todayInCapeTown } from "./Schedule";
import { ErrorText, explain, Page, Pill, PrivateNumberNote, say, useLoad } from "./ui";

/** What one person has to do, as the office sees it. */
interface Todo {
  id: string;
  what: string;
  who: { id: string; name: string };
  due: string | null;
  jobNumber: number | null;
  madeBy: string;
  doneBy: string | null;
  doneAt: number | null;
}
interface Todos {
  open: Todo[];
  done: Todo[];
}
interface Person {
  id: string;
  name: string;
  role: Role;
}

const ERRORS: Record<string, string> = {
  what_required: "Write what has to be done.",
  person_required: "Choose who it's for.",
  invalid_date: "That date isn't valid.",
  job_not_found: "There is no job with that number.",
  too_long: "This is too long. Make it shorter.",
  todo_not_editable: "This was ticked off before today, or by somebody else. Ask the office to open it again.",
};
const when = (ms: number) => new Date(ms).toLocaleString("en-ZA", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Africa/Johannesburg" });

function Due({ due }: { due: string | null }) {
  if (!due) return null;
  const today = todayInCapeTown();
  return due < today ? <Pill tone="hot">Overdue since {dayLabel(due)}</Pill> : <Pill tone={due === today ? "warn" : undefined}>{due === today ? "Today" : `By ${dayLabel(due)}`}</Pill>;
}

/** Open to-dos, each with a tick, and a way to change it. */
function TodoList({ todos, names, withJob, onChanged }: { todos: Todo[]; /** Say who each one is for. */ names?: boolean; withJob?: boolean; onChanged: () => Promise<void> }) {
  const [editing, setEditing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function tick(t: Todo) {
    setError(null);
    try {
      await api("PATCH", `/todos/${t.id}`, { done: true });
      say("Ticked off");
      await onChanged();
    } catch (err) {
      setError(explain(err, "Couldn't tick it off.", ERRORS));
    }
  }
  return (
    <>
      <ul className="list">
        {todos.map((t) =>
          editing === t.id ? (
            <li key={t.id}><TodoForm todo={t} withJob={withJob} onDone={async (changed) => { setEditing(null); if (changed) await onChanged(); }} /></li>
          ) : (
            <li key={t.id}>
              <div>
                <label className="checkbox"><input type="checkbox" checked={false} onChange={() => tick(t)} /><span className="notes">{t.what}</span></label>
                <div className="todo-facts">
                  <Due due={t.due} />
                  {names && <span className="muted small">For {t.who.name}</span>}
                  {withJob && t.jobNumber !== null && <Link className="big-link" to={`/jobs/${jobRef(t.jobNumber)}`}>{jobRef(t.jobNumber)}</Link>}
                </div>
              </div>
              <button className="secondary" aria-label={`Change: ${t.what}`} onClick={() => setEditing(t.id)}>Change</button>
            </li>
          ),
        )}
      </ul>
      <ErrorText>{error}</ErrorText>
    </>
  );
}

/** What was ticked off last, with who and when. */
function TickedOff({ todos, onChanged }: { todos: Todo[]; onChanged: () => Promise<void> }) {
  const [error, setError] = useState<string | null>(null);
  if (todos.length === 0) return null;
  async function open(t: Todo) {
    setError(null);
    try {
      await api("PATCH", `/todos/${t.id}`, { done: false });
      await onChanged();
    } catch (err) {
      setError(explain(err, "Couldn't open it again."));
    }
  }
  return (
    <details className="small-print">
      <summary>Ticked off</summary>
      <ul className="list">
        {todos.map((t) => (
          <li key={t.id}>
            <div>
              <span className="notes">{t.what}</span>
              <div className="muted small">{t.doneBy === t.who.name ? `${t.doneBy}, ${when(t.doneAt!)}` : `For ${t.who.name}, ticked off by ${t.doneBy}, ${when(t.doneAt!)}`}</div>
            </div>
            <button className="secondary" aria-label={`Open again: ${t.what}`} onClick={() => open(t)}>Open again</button>
          </li>
        ))}
      </ul>
      <ErrorText>{error}</ErrorText>
    </details>
  );
}

/** A new to-do, or one that is changed. On a job's page, `job` is that job. */
function TodoForm({ todo, job, withJob, onDone }: { todo?: Todo; job?: string; withJob?: boolean; onDone: (changed: boolean) => void }) {
  const { data: staff, waiting } = useLoad<Person[]>("/staff", "Couldn't load who works here.");
  const [what, setWhat] = useState(todo?.what ?? "");
  const [who, setWho] = useState(todo?.who.id ?? "");
  const [due, setDue] = useState(todo?.due ?? "");
  const [about, setAbout] = useState(todo?.jobNumber ? jobRef(todo.jobNumber) : "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!staff) return waiting;

  async function send(save: () => Promise<unknown>, said: string) {
    setBusy(true);
    setError(null);
    try {
      await save();
      say(said);
      onDone(true);
    } catch (err) {
      setError(explain(err, "Couldn't save that.", ERRORS));
      setBusy(false);
    }
  }
  const save = (e: FormEvent) => {
    e.preventDefault();
    const body = { what, who, due, ...(job ? { job } : withJob && { job: about }) };
    void send(() => (todo ? api("PATCH", `/todos/${todo.id}`, body) : api("POST", "/todos", body)), "Saved");
  };
  // Somebody whose login is off keeps what they have, until somebody else gets it.
  const choices = todo && !staff.some((p) => p.id === todo.who.id) ? [...staff, todo.who] : staff;
  return (
    <form className="stack form" onSubmit={save}>
      <label>
        What has to be done?
        <textarea required autoFocus rows={2} maxLength={500} value={what} onChange={(e) => setWhat(e.target.value)} />
      </label>
      <PrivateNumberNote text={what} />
      <div className="two-col">
        <label>
          Who
          <select required value={who} onChange={(e) => setWho(e.target.value)}>
            <option value="">Choose…</option>
            {choices.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        <label>By when, if it matters<input type="date" value={due} onChange={(e) => setDue(e.target.value)} /></label>
      </div>
      {withJob && <label>Job number, if it's about a job<input autoCapitalize="characters" autoComplete="off" value={about} onChange={(e) => setAbout(e.target.value)} placeholder="Such as AR9010" /></label>}
      {(job || about.trim()) && <p className="muted small">A technician can open the job until this is ticked off.</p>}
      <ErrorText>{error}</ErrorText>
      <div className="row">
        <button type="button" className="secondary" onClick={() => onDone(false)}>Cancel</button>
        <button disabled={busy}>{busy ? "Saving…" : "Save"}</button>
      </div>
      {todo && <button type="button" className="link danger" disabled={busy} onClick={() => { if (confirm("Delete this to-do? It leaves no trace.")) void send(() => api("DELETE", `/todos/${todo.id}`), "Deleted"); }}>Delete it</button>}
    </form>
  );
}

/** Everybody's open to-dos, at /to-dos: their own first, and then person by person. */
export function TodosView({ me }: { me: string }) {
  const { data, reload, waiting } = useLoad<Todos>("/todos", "Couldn't load the to-dos.");
  const [adding, setAdding] = useState(false);
  const people = [...new Map(data?.open.map((t) => [t.who.id, t.who])).values()].sort((a, b) => Number(b.id === me) - Number(a.id === me) || a.name.localeCompare(b.name));
  return (
    <Page title="To-dos" action={!adding && <button onClick={() => setAdding(true)}>New to-do</button>}>
      {adding && <TodoForm withJob onDone={(saved) => { setAdding(false); if (saved) void reload(); }} />}
      {!data ? waiting : people.length === 0 && <p className="muted">Nothing to do.</p>}
      {people.map((p) => (
        <section key={p.id} aria-label={p.name}>
          <h2>{p.id === me ? "Mine" : p.name}</h2>
          <TodoList todos={data!.open.filter((t) => t.who.id === p.id)} withJob onChanged={reload} />
        </section>
      ))}
      {data && <TickedOff todos={data.done} onChanged={reload} />}
    </Page>
  );
}

/** The to-dos of one job, on its page. */
export function JobTodos({ jobId }: { jobId: string }) {
  const { data, reload, waiting } = useLoad<Todos>(`/todos?job=${jobId}`, "Couldn't load the to-dos.");
  const [adding, setAdding] = useState(false);
  return (
    <section>
      <h2>To-dos</h2>
      {!data ? waiting : data.open.length === 0 && !adding && <p className="muted">Nothing to do for this job.</p>}
      {data && <TodoList todos={data.open} names onChanged={reload} />}
      {adding ? <TodoForm job={jobId} onDone={(saved) => { setAdding(false); if (saved) void reload(); }} /> : <button className="secondary" onClick={() => setAdding(true)}>Add a to-do</button>}
      {data && <TickedOff todos={data.done} onChanged={reload} />}
    </section>
  );
}

/** Who looks after a job. A technician then sees it without a visit. */
export function AssignedTo({ job, canChange, onSaved }: { job: Job; canChange: boolean; onSaved: (job: Job) => void }) {
  const { data: staff } = useLoad<Person[]>("/staff");
  const [error, setError] = useState<string | null>(null);
  const now = job.assignedTo;
  if (!canChange || !staff) return <>{now?.name ?? "Nobody"}</>;
  async function assign(who: string) {
    setError(null);
    try {
      onSaved(await api<Job>("PUT", `/jobs/${job.id}/assigned`, { who: who || null }));
      say("Saved");
    } catch (err) {
      setError(explain(err, "Couldn't save that.", { ...JOB_ERRORS, person_required: "Their login is off by now. Choose somebody else." }));
    }
  }
  return (
    <>
      <select aria-label="Assigned to" value={now?.id ?? ""} onChange={(e) => assign(e.target.value)}>
        <option value="">Nobody</option>
        {now && !staff.some((p) => p.id === now.id) && <option value={now.id}>{now.name}</option>}
        {staff.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
      <span className="muted small">A technician sees it under My jobs while it's open, also without a visit.</span>
      <ErrorText>{error}</ErrorText>
    </>
  );
}

interface MyTodo {
  id: string;
  what: string;
  due: string | null;
  jobNumber: number | null;
  /** Null for one that they made themselves. */
  by: string | null;
  done: boolean;
}

/** A technician's own to-dos, on My day. */
export function MyTodos() {
  const { data: todos, reload, waiting } = useLoad<MyTodo[]>("/my/todos", "Couldn't load your to-dos.");
  const [adding, setAdding] = useState(false);
  const [what, setWhat] = useState("");
  const [due, setDue] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function save(change: () => Promise<unknown>, problem: string): Promise<boolean> {
    setError(null);
    try {
      await change();
      await reload();
      return true;
    } catch (err) {
      setError(explain(err, problem, ERRORS));
      return false;
    }
  }
  async function add(e: FormEvent) {
    e.preventDefault();
    if (!(await save(() => api("POST", "/my/todos", { what, due }), "Couldn't save that."))) return;
    setAdding(false);
    setWhat("");
    setDue("");
  }
  return (
    <section>
      <h2>Assigned to me</h2>
      {!todos ? waiting : todos.length === 0 && !adding && <p className="muted">Nothing to do.</p>}
      <ul className="list">
        {todos?.map((t) => (
          <li key={t.id} className={t.done ? "done" : ""}>
            <div>
              <label className="checkbox">
                <input type="checkbox" checked={t.done} onChange={(e) => save(() => api("PATCH", `/my/todos/${t.id}`, { done: e.target.checked }), "Couldn't save that.")} />
                <span className="notes">{t.what}</span>
              </label>
              <div className="todo-facts">
                {t.done ? <Pill tone="good">Done</Pill> : <Due due={t.due} />}
                {t.by && <span className="muted small">From {t.by}</span>}
                {t.jobNumber !== null && !t.done && <Link className="big-link" to={`/jobs/${jobRef(t.jobNumber)}`}>{jobRef(t.jobNumber)}</Link>}
              </div>
            </div>
          </li>
        ))}
      </ul>
      <ErrorText>{error}</ErrorText>
      {adding ? (
        <form className="stack form" onSubmit={add}>
          <label>What do you have to do?<textarea required autoFocus rows={2} maxLength={500} value={what} onChange={(e) => setWhat(e.target.value)} /></label>
          <PrivateNumberNote text={what} />
          <label>By when, if it matters<input type="date" value={due} onChange={(e) => setDue(e.target.value)} /></label>
          <div className="row">
            <button type="button" className="secondary" onClick={() => { setAdding(false); setError(null); }}>Cancel</button>
            <button>Save</button>
          </div>
        </form>
      ) : (
        <button className="secondary" onClick={() => setAdding(true)}>Add one for myself</button>
      )}
    </section>
  );
}
