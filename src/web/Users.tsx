import { useEffect, useState, type FormEvent } from "react";
import { api, ApiError, roleName, type User } from "./api";

interface ListedUser extends User {
  phone: string | null;
  lastSignInAt: number | null;
}
type RoleChoice = "owner" | "office" | "technician";
interface Input {
  name: string;
  email: string;
  phone: string;
  role: RoleChoice;
}

const ERRORS: Record<string, string> = {
  name_required: "Enter a name.",
  invalid_email: "That email address doesn't look right.",
  invalid_phone: "That isn't a South African phone number.",
  email_taken: "That email already has a login.",
  cannot_change_self: "Another owner has to change your own role or switch your login off.",
  last_owner: "There has to be at least one owner.",
};
const CAN_SEE: Record<RoleChoice, string> = {
  technician: "Sees only their own visits, with the history of those jobs.",
  office: "Sees all jobs, contacts and companies, the planner and parts.",
  owner: "Sees everything the office sees, and manages the users and the settings.",
};
const choiceOf = (u: User): RoleChoice => (u.isOwner ? "owner" : u.role);
const when = (ms: number) => new Date(ms).toLocaleString("en-ZA", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Africa/Johannesburg" });

export function Users({ me }: { me: User }) {
  const [users, setUsers] = useState<ListedUser[] | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const load = () => api<ListedUser[]>("GET", "/users").then(setUsers);
  useEffect(() => {
    load().catch(() => setMessage("Couldn't load the users."));
  }, []);

  /** Saves a change and reads the list again. Answers what went wrong, or null. */
  async function send(method: string, path: string, body?: unknown): Promise<string | null> {
    try {
      await api(method, `/users${path}`, body);
      await load();
      return null;
    } catch (err) {
      return (err instanceof ApiError && ERRORS[err.code]) || "Couldn't save. Check your connection and try again.";
    }
  }
  const act = async (question: string, method: string, path: string, body?: unknown) => {
    if (confirm(question)) setMessage(await send(method, path, body));
  };

  if (!users) return message ? <p className="error">{message}</p> : <p className="muted">Loading…</p>;
  return (
    <section className="stack">
      <h2>Users</h2>
      {message && <p className="error" role="alert">{message}</p>}
      <ul className="list">
        {users.map((u) =>
          editing === u.id ? (
            <li key={u.id}>
              <UserForm
                initial={{ name: u.name, email: u.email, phone: u.phone ?? "", role: choiceOf(u) }}
                lockRole={u.id === me.id}
                submitLabel="Save"
                onCancel={() => setEditing(null)}
                onSubmit={async (input) => {
                  if (input.email.trim().toLowerCase() !== u.email && !confirm(`Sign-in codes for ${input.name} will go to ${input.email.trim()} from now on. Is that address right?`)) return "Not saved.";
                  const problem = await send("PATCH", `/${u.id}`, u.id === me.id ? { ...input, role: undefined } : input);
                  if (!problem) setEditing(null);
                  return problem;
                }}
              />
            </li>
          ) : (
            <li key={u.id} className={u.active ? "" : "inactive"}>
              <div>
                <strong>{u.name}</strong> <span className="tag">{roleName(u)}</span>
                {!u.active && <span className="tag">Switched off</span>}
                <div className="muted small">{[u.email, u.phone].filter(Boolean).join(" · ")}</div>
                <div className="muted small">{u.lastSignInAt ? `Last signed in ${when(u.lastSignInAt)}` : "Hasn't signed in yet"}</div>
              </div>
              <div className="row-actions">
                <button className="secondary" onClick={() => setEditing(u.id)}>Edit</button>
                {u.active && (
                  <button
                    className="secondary"
                    onClick={() => act(`Sign ${u.name} out on every phone and computer? They can sign in again with a new code. If their email is also on a lost phone, switch the login off instead.`, "POST", `/${u.id}/sign-out`)}
                  >
                    Sign out all devices
                  </button>
                )}
                {u.id !== me.id &&
                  (u.active ? (
                    <button className="secondary" onClick={() => act(`Switch off the login of ${u.name}? They're signed out straight away. Their jobs, visits and reports stay.`, "PATCH", `/${u.id}`, { active: false })}>Switch off</button>
                  ) : (
                    <button className="secondary" onClick={async () => setMessage(await send("PATCH", `/${u.id}`, { active: true }))}>Switch on</button>
                  ))}
              </div>
            </li>
          ),
        )}
      </ul>
      <div className="card stack">
        <h3>Add a user</h3>
        <UserForm key={users.length} initial={{ name: "", email: "", phone: "", role: "technician" }} submitLabel="Add user" onSubmit={(input) => send("POST", "", input)} />
      </div>
    </section>
  );
}

function UserForm({ initial, lockRole, submitLabel, onSubmit, onCancel }: {
  initial: Input;
  lockRole?: boolean;
  submitLabel: string;
  onSubmit: (input: Input) => Promise<string | null>;
  onCancel?: () => void;
}) {
  const [input, setInput] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (change: Partial<Input>) => setInput({ ...input, ...change });

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(await onSubmit(input));
    setBusy(false);
  }

  return (
    <form onSubmit={submit} className="stack" style={{ flex: 1 }}>
      <label>
        Name
        <input required value={input.name} onChange={(e) => set({ name: e.target.value })} />
      </label>
      <label>
        Email, for the sign-in codes
        <input type="email" required value={input.email} onChange={(e) => set({ email: e.target.value })} />
      </label>
      <label>
        Phone
        <input type="tel" value={input.phone} onChange={(e) => set({ phone: e.target.value })} />
      </label>
      <label>
        Role
        <select value={input.role} disabled={lockRole} onChange={(e) => set({ role: e.target.value as RoleChoice })}>
          <option value="technician">Technician</option>
          <option value="office">Office</option>
          <option value="owner">Owner</option>
        </select>
      </label>
      <p className="muted small">{lockRole ? "Another owner can change your role." : CAN_SEE[input.role]}</p>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="row">
        {onCancel && <button type="button" className="secondary" onClick={onCancel}>Cancel</button>}
        <button disabled={busy}>{submitLabel}</button>
      </div>
    </form>
  );
}
