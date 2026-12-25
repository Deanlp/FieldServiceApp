import { useEffect, useRef, useState, type FormEvent } from "react";
import { FEATURES } from "../domain/features";
import { api } from "./api";
import { ContactJobs } from "./Jobs";
import { Link, navigate, setQuery, useAddress } from "./router";
import { ErrorText, explain, Page, say, useLoad } from "./ui";

export interface Address {
  line: string;
  suburb: string;
}
export interface Contact {
  id: string;
  kind: "person" | "organisation";
  name: string;
  phones: string[];
  email: string | null;
  addresses: Address[];
}
export interface SyncStatus {
  status: "pending" | "ok" | "failed";
  externalId: string | null;
  lastError: string | null;
  lastAttemptAt: number | null;
  nextAttemptAt: number | null;
  syncedAt: number | null;
}
type Syncs = { zohoBooks: SyncStatus | null; bigin: SyncStatus | null };
type ContactWithSync = Contact & { sync?: Syncs };
interface Warning {
  field: "phone" | "email";
  value: string;
  contactId: string;
  contactName: string;
}

/** "+27821234567" -> "082 123 4567" */
export const displayPhone = (e164: string) => {
  const n = `0${e164.slice(3)}`;
  return `${n.slice(0, 3)} ${n.slice(3, 6)} ${n.slice(6)}`;
};

/** Find a contact, at /people. With `forJob`, at /jobs/new: who is the new job for? */
export function ContactSearch({ forJob = false }: { forJob?: boolean }) {
  const [q, setQ] = useState(useAddress().query.get("q") ?? "");
  const [results, setResults] = useState<Contact[]>([]);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef("");

  useEffect(() => {
    latest.current = q;
    const t = setTimeout(() => {
      setQuery({ q: q.trim() || null }); // Back from a contact shows the same search again
      if (q.trim().length < 2) return setResults([]);
      api<Contact[]>("GET", `/contacts?q=${encodeURIComponent(q)}`).then(
        (r) => {
          if (latest.current !== q) return;
          setResults(r);
          setError(null);
        },
        (err) => setError(explain(err, "Couldn't search.")),
      );
    }, 150);
    return () => clearTimeout(t);
  }, [q]);

  const looksLikePhone = /^[+\d\s()\-.]{3,}$/.test(q.trim());
  const details = new URLSearchParams({ ...(looksLikePhone && { phone: q.trim() }), ...(forJob && { job: "yes" }) }).toString();
  const add = (
    <Link className={`button${results.length || !forJob ? " secondary" : ""}`} to={`/people/new${details ? `?${details}` : ""}`}>
      New contact{looksLikePhone && results.length === 0 ? ` for ${q.trim()}` : ""}
    </Link>
  );

  return (
    <Page
      title={forJob ? "New job" : "People"}
      sub={forJob && "First find the person at the address, or add them"}
      back={forJob ? { to: "/jobs", label: "Jobs" } : undefined}
      action={!forJob && add}
    >
      <label className="form">
        Find a contact
        <input type="search" placeholder="Phone number, name or email" value={q} onChange={(e) => setQ(e.target.value)} />
      </label>
      <ErrorText>{error}</ErrorText>
      {results.length > 0 && (
        <ul className="list">
          {results.map((c) => (
            <li key={c.id}>
              <Link className="item" to={`/people/${c.id}${forJob ? "/new-job" : ""}`}>
                <strong>{c.name}</strong>
                <span>{c.phones.map(displayPhone).join(", ")}</span>
                {c.addresses[0]?.suburb && <span className="muted small">{c.addresses[0].suburb}</span>}
              </Link>
            </li>
          ))}
        </ul>
      )}
      {q.trim().length >= 2 && results.length === 0 && !error && <p className="muted">No matching contact.</p>}
      {forJob && <p>{add}</p>}
    </Page>
  );
}

/** One contact, at /people/:id. */
export function ContactView({ id }: { id: string }) {
  const { data: contact, setData: setContact, reload, waiting } = useLoad<ContactWithSync>(`/contacts/${id}`, "Couldn't load the contact.");
  const [editing, setEditing] = useState(false);
  const warnings = (useAddress().note as { duplicates?: Warning[] } | undefined)?.duplicates ?? [];

  // Pushes run just after a save: look again shortly while one is still on its way.
  const sending = contact?.sync?.zohoBooks?.status === "pending" || contact?.sync?.bigin?.status === "pending";
  useEffect(() => {
    if (!sending) return;
    const t = setTimeout(reload, 3000);
    return () => clearTimeout(t);
  }, [contact]);

  const back = { to: "/people", label: "People" };
  if (!contact) return <Page title="Contact" back={back}>{waiting}</Page>;
  if (editing)
    return (
      <ContactForm
        initial={contact}
        onCancel={() => setEditing(false)}
        onSaved={(c, duplicates) => {
          setContact(c);
          setEditing(false);
          navigate(`/people/${id}`, { replace: true, note: { duplicates } });
          void reload(); // picks up the Bigin and Zoho Books pushes the edit started
        }}
      />
    );

  return (
    <Page
      title={contact.name}
      sub={contact.kind === "person" ? "Person" : "Organisation"}
      back={back}
      action={<Link className="button" to={`/people/${id}/new-job`}>New job</Link>}
    >
      <WarningList warnings={warnings} />
      <div className="columns">
        <section>
          <h2>Details</h2>
          <dl>
            <dt>Phone</dt>
            <dd>{contact.phones.map((p) => <a key={p} href={`tel:${p}`} className="big-link">{displayPhone(p)}</a>)}</dd>
            <dt>Email</dt>
            <dd>{contact.email ? <a href={`mailto:${contact.email}`}>{contact.email}</a> : "Not set"}</dd>
            <dt>Address</dt>
            <dd>{contact.addresses.filter((a) => a.line || a.suburb).map((a, i) => <div key={i}>{[a.line, a.suburb].filter(Boolean).join(", ")}</div>)}</dd>
          </dl>
          <button className="secondary" onClick={() => setEditing(true)}>Edit</button>
        </section>
        <section>
          <h2>Jobs</h2>
          <ContactJobs contactId={contact.id} />
        </section>
      </div>
      {FEATURES.contactPush && (
        <div className="card stack small">
          <SyncLine
            contactId={contact.id}
            system="zoho-books"
            label="Zoho Books"
            notYet="Not in Zoho Books yet. It is sent automatically when a Quote or invoice needs it."
            status={contact.sync?.zohoBooks ?? null}
            onChange={(zohoBooks) => setContact({ ...contact, sync: { ...contact.sync!, zohoBooks } })}
          />
          <SyncLine
            contactId={contact.id}
            system="bigin"
            label="Bigin"
            notYet="Not sent to Bigin yet."
            status={contact.sync?.bigin ?? null}
            onChange={(bigin) => setContact({ ...contact, sync: { ...contact.sync!, bigin } })}
          />
        </div>
      )}
    </Page>
  );
}

const when = (ms: number) =>
  new Date(ms).toLocaleString("en-ZA", { timeZone: "Africa/Johannesburg", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** Whether this Contact is in one outside system, how the last push went, and a button to send or retry. */
function SyncLine({
  contactId, system, label, notYet, status, onChange,
}: {
  contactId: string; system: "zoho-books" | "bigin"; label: string; notYet: string; status: SyncStatus | null; onChange: (s: SyncStatus) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function push() {
    setBusy(true);
    setError(null);
    try {
      onChange(await api<SyncStatus>("POST", `/contacts/${contactId}/sync/${system}`));
    } catch (err) {
      setError(explain(err, "Couldn't send it."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack sync-line">
      <strong>{label}</strong>
      {!status && <p className="muted">{notYet}</p>}
      {status?.status === "ok" && <p>✓ Up to date{status.syncedAt ? ` (sent ${when(status.syncedAt)})` : ""}</p>}
      {status?.status === "pending" && <p className="muted">Sending…</p>}
      {status?.status === "failed" && (
        <div role="alert">
          <p className="error">Last send failed{status.lastAttemptAt ? ` (${when(status.lastAttemptAt)})` : ""}: {status.lastError}</p>
          <p className="muted">
            {status.nextAttemptAt ? `It will try again automatically at ${when(status.nextAttemptAt)}.` : "It won't try again by itself. Fix the details if needed, then retry."}
          </p>
        </div>
      )}
      <ErrorText>{error}</ErrorText>
      {/* Bigin gets every change by itself, so it only needs a button to retry. */}
      {(system === "zoho-books" || status?.status !== "ok") && status?.status !== "pending" && (
        <button className="secondary" disabled={busy} onClick={push}>
          {busy ? "Sending…" : !status ? `Send to ${label} now` : status.status === "failed" ? "Retry now" : "Send again"}
        </button>
      )}
    </div>
  );
}

function WarningList({ warnings }: { warnings: Warning[] }) {
  if (warnings.length === 0) return null;
  return (
    <div className="note" role="status">
      <strong>Possible duplicate</strong>
      {warnings.map((w, i) => (
        <p key={i}>
          This {w.field === "phone" ? `number (${displayPhone(w.value)})` : `email (${w.value})`} also belongs to{" "}
          <Link to={`/people/${w.contactId}`}>{w.contactName}</Link>.
        </p>
      ))}
    </div>
  );
}

const ERRORS: Record<string, string> = {
  invalid_phone: "One of the phone numbers isn't a valid South African number.",
  invalid_email: "That email address doesn't look right.",
  kind_name_and_phone_required: "Enter a name and at least one phone number.",
};

const EMPTY: Omit<Contact, "id"> = { kind: "person", name: "", phones: [], email: null, addresses: [{ line: "", suburb: "" }] };

/** Edits a contact, or adds one at /people/new. With ?job=yes it goes on to that contact's new job. */
export function ContactForm({
  initial: given,
  onCancel,
  onSaved,
}: {
  initial?: Contact;
  onCancel?: () => void;
  onSaved?: (c: Contact, warnings: Warning[]) => void;
}) {
  const { query } = useAddress();
  const forJob = query.get("job") === "yes";
  const initial: Omit<Contact, "id"> & { id?: string } = given ?? { ...EMPTY, phones: query.get("phone") ? [query.get("phone")!] : [] };
  const [kind, setKind] = useState(initial.kind);
  const [name, setName] = useState(initial.name);
  const [phones, setPhones] = useState(initial.phones.length ? initial.phones.map((p) => (p.startsWith("+27") ? displayPhone(p) : p)) : [""]);
  const [email, setEmail] = useState(initial.email ?? "");
  const [line, setLine] = useState(initial.addresses[0]?.line ?? "");
  const [suburb, setSuburb] = useState(initial.addresses[0]?.suburb ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const body = {
      kind,
      name,
      phones: phones.filter((p) => p.trim()),
      email: email || null,
      addresses: [{ line, suburb }, ...initial.addresses.slice(1)],
    };
    try {
      const res = initial.id
        ? await api<{ contact: Contact; warnings: Warning[] }>("PATCH", `/contacts/${initial.id}`, body)
        : await api<{ contact: Contact; warnings: Warning[] }>("POST", "/contacts", body);
      say(`${res.contact.name} is saved`);
      if (onSaved) onSaved(res.contact, res.warnings);
      else navigate(`/people/${res.contact.id}${forJob && !res.warnings.length ? "/new-job" : ""}`, { replace: true, note: { duplicates: res.warnings } });
    } catch (err) {
      setError(explain(err, "Couldn't save the contact.", ERRORS));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Page title={initial.id ? "Edit contact" : "New contact"} back={initial.id ? undefined : forJob ? { to: "/jobs/new", label: "New job" } : { to: "/people", label: "People" }}>
    <form onSubmit={save} className="stack form">
      <div className="chips" role="group" aria-label="Kind of contact">
        <button type="button" aria-pressed={kind === "person"} onClick={() => setKind("person")}>Person</button>
        <button type="button" aria-pressed={kind === "organisation"} onClick={() => setKind("organisation")}>Organisation</button>
      </div>
      <label>
        Name
        <input required value={name} onChange={(e) => setName(e.target.value)} autoFocus />
      </label>
      {phones.map((p, i) => (
        <label key={i}>
          {i === 0 ? "Phone" : `Phone ${i + 1}`}
          <input type="tel" inputMode="tel" required={i === 0} value={p} onChange={(e) => setPhones(phones.map((x, j) => (j === i ? e.target.value : x)))} />
        </label>
      ))}
      <button type="button" className="link" onClick={() => setPhones([...phones, ""])}>+ Another phone number</button>
      <label>
        Email
        <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
      </label>
      <label>
        Street address
        <input value={line} onChange={(e) => setLine(e.target.value)} placeholder="Such as 14 Kettle Lane, Unit 4" />
      </label>
      <label>
        Suburb
        <input value={suburb} onChange={(e) => setSuburb(e.target.value)} />
      </label>
      <ErrorText>{error}</ErrorText>
      <div className="row">
        <button type="button" className="secondary" onClick={onCancel ?? (() => navigate(forJob ? "/jobs/new" : "/people", { replace: true }))}>Cancel</button>
        <button disabled={busy}>{busy ? "Saving…" : "Save"}</button>
      </div>
    </form>
    </Page>
  );
}
