import { useEffect, useRef, useState, type FormEvent } from "react";
import { FEATURES } from "../domain/features";
import { displayPhone, isPhone } from "../domain/phone";
import { api, ApiError } from "./api";
import { ContactJobs } from "./Jobs";
import { Link, navigate, setQuery, useAddress } from "./router";
import { ErrorText, explain, Loading, Page, Pill, PrivateNumberNote, say, useLoad } from "./ui";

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
  notes: string | null;
  company: { id: string; name: string } | null;
  /** A copy of a Bigin record, which is changed in Bigin until the switch. */
  fromBigin: boolean;
}
/** What a person fills in on the form. */
export type Details = Pick<Contact, "kind" | "name" | "phones" | "email" | "addresses"> & Partial<Pick<Contact, "notes" | "company">>;
export interface SyncStatus {
  status: "pending" | "ok" | "failed";
  externalId: string | null;
  lastError: string | null;
  lastAttemptAt: number | null;
  nextAttemptAt: number | null;
  syncedAt: number | null;
}
type OpenContact = Contact & { people: Contact[]; sync?: { zohoBooks: SyncStatus | null } };
export interface Warning {
  field: "phone" | "email";
  value: string;
  contactId: string;
  contactName: string;
}

/** Whether what somebody searched for is a phone number, or part of one. */
export const looksLikePhone = (q: string) => /^[+\d\s()\-.]{3,}$/.test(q.trim());

/** A number to call, or one that somebody has to look at first. */
export const PhoneLine = ({ phone }: { phone: string }) =>
  isPhone(phone) ? <a href={`tel:${phone}`} className="big-link">{displayPhone(phone)}</a> : <p>{phone} <Pill tone="warn">Check this number</Pill></p>;

type Kind = Contact["kind"];
/** A contact in a list: on how many jobs, and for a company how many contacts. */
type Listed = Contact & { jobs: number; peopleCount: number };
interface PeoplePage {
  contacts: Listed[];
  counts: Record<Kind, number>;
  more: boolean;
}
const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
/** An address or a company, for under a name in a list. */
const whereabouts = (c: Contact) => c.company?.name ?? [c.addresses[0]?.line, c.addresses[0]?.suburb].filter(Boolean).join(", ");

/** The contacts, or the companies with ?show=companies, at /people. */
export function People() {
  const address = useAddress();
  const kind: Kind = address.query.get("show") === "companies" ? "organisation" : "person";
  const [q, setQ] = useState(address.find);
  const [list, setList] = useState<(PeoplePage & { asked: string }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const asked = `${kind} ${q.trim()}`;
  const latest = useRef("");

  const read = (page: number) => api<PeoplePage>("GET", `/contacts/list?kind=${kind}&page=${page}&q=${encodeURIComponent(q.trim())}`);
  useEffect(() => {
    latest.current = asked;
    const t = setTimeout(() => {
      read(1).then(
        (r) => {
          if (latest.current !== asked) return;
          setList({ ...r, asked });
          setError(null);
        },
        (err) => setError(explain(err, "Couldn't load the list.")),
      );
    }, list ? 150 : 0);
    return () => clearTimeout(t);
  }, [asked]);

  function search(words: string) {
    setQ(words);
    setQuery({}, words.trim()); // Back from a contact shows the same search again
  }
  async function more() {
    setBusy(true);
    try {
      const next = await read(Math.floor(list!.contacts.length / 50) + 1);
      if (latest.current === asked) setList({ ...next, asked, contacts: [...list!.contacts, ...next.contacts] });
    } catch (err) {
      setError(explain(err, "Couldn't load more."));
    } finally {
      setBusy(false);
    }
  }

  const people = kind === "person";
  const shown = list?.asked.startsWith(`${kind} `) ? list : null;
  const none = shown !== null && shown.asked === asked && shown.contacts.length === 0;
  const number = looksLikePhone(q);
  return (
    <Page
      title="People"
      action={
        <Link className="button secondary" to={people ? "/people/new" : "/people/new?kind=company"} find={number || none ? q.trim() : undefined}>
          {people ? "New contact" : "New company"}{none && q.trim() ? ` for ${q.trim()}` : ""}
        </Link>
      }
    >
      <div className="chips" role="group" aria-label="Which list">
        <button type="button" aria-pressed={people} onClick={() => setQuery({ show: null })}>Contacts {list?.counts.person ?? ""}</button>
        <button type="button" aria-pressed={!people} onClick={() => setQuery({ show: "companies" })}>Companies {list?.counts.organisation ?? ""}</button>
      </div>
      <label className="form">
        {people ? "Find a contact" : "Find a company"}
        <input type="search" placeholder="Phone number, name or email" value={q} onChange={(e) => search(e.target.value)} />
      </label>
      <ErrorText>{error}</ErrorText>
      {!shown && !error && <Loading />}
      {shown && shown.contacts.length > 0 && (
        <ul className="list">
          {shown.contacts.map((c) => (
            <li key={c.id}>
              <Link className="item" to={`/people/${c.id}`}>
                <strong>{c.name}</strong>
                <span className="pills"><Pill>{people ? many(c.jobs, "job") : many(c.peopleCount, "contact")}</Pill></span>
                <span>{c.phones.map(displayPhone).join(", ")}</span>
                <span className="muted small">{whereabouts(c)}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {none && <p className="muted" role="status">{q.trim() ? (people ? "No matching contact." : "No matching company.") : people ? "No contacts yet." : "No companies yet."}</p>}
      {shown?.more && <button type="button" className="secondary" disabled={busy} onClick={more}>{busy ? "Loading…" : "Show more"}</button>}
    </Page>
  );
}

/** One contact, at /people/:id. */
export function ContactView({ id, owner }: { id: string; owner: boolean }) {
  const { data: contact, setData: setContact, reload, waiting } = useLoad<OpenContact>(`/contacts/${id}`, "Couldn't load the contact.");
  const [editing, setEditing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const warnings = (useAddress().note as { duplicates?: Warning[] } | undefined)?.duplicates ?? [];

  // Pushes run just after a save: look again shortly while one is still on its way.
  const sending = contact?.sync?.zohoBooks?.status === "pending";
  useEffect(() => {
    if (!sending) return;
    const t = setTimeout(reload, 3000);
    return () => clearTimeout(t);
  }, [contact]);

  const company = contact?.kind === "organisation";
  const back = { to: company ? "/people?show=companies" : "/people", label: "People" };
  if (!contact) return <Page title="Contact" back={back}>{waiting}</Page>;
  if (editing)
    return (
      <ContactForm
        initial={contact}
        onCancel={() => setEditing(false)}
        onSaved={(c, duplicates) => {
          setContact({ ...c, people: contact.people });
          setEditing(false);
          navigate(`/people/${id}`, { replace: true, note: { duplicates } });
          void reload(); // picks up the push to Zoho Books that the edit started
        }}
      />
    );

  async function remove() {
    const people = contact!.people.length > 0 ? ` Its ${many(contact!.people.length, "contact")} will stay, without a company.` : "";
    if (!confirm(`Delete ${contact!.name}? It can't be brought back.${people}`)) return;
    try {
      await api("DELETE", `/contacts/${id}`);
      say(`${contact!.name} is deleted`);
      navigate(back.to, { replace: true });
    } catch (err) {
      setProblem(explain(err, "Couldn't delete it.", ERRORS));
    }
  }

  return (
    <Page
      title={contact.name}
      tab={company ? "Company" : "Contact"}
      sub={company ? "Company" : contact.company ? <Link to={`/people/${contact.company.id}`}>{contact.company.name}</Link> : "Not linked to a company"}
      back={back}
      action={<Link className="button" to={`/people/${id}/new-job`}>New job</Link>}
    >
      <WarningList warnings={warnings} />
      <div className="columns">
        <section>
          <h2>Details</h2>
          <dl>
            <dt>Phone</dt>
            <dd>{contact.phones.length ? contact.phones.map((p) => <PhoneLine key={p} phone={p} />) : "Not set"}</dd>
            <dt>Email</dt>
            <dd>{contact.email ? <a href={`mailto:${contact.email}`}>{contact.email}</a> : "Not set"}</dd>
            <dt>Address</dt>
            <dd>{contact.addresses.length ? contact.addresses.map((a, i) => <div key={i}>{[a.line, a.suburb].filter(Boolean).join(", ")}</div>) : "Not set"}</dd>
            {contact.notes && <><dt>Notes</dt><dd className="notes">{contact.notes}</dd></>}
          </dl>
          {contact.fromBigin ? <p className="note">Change this in Bigin. The change shows here within 30 minutes.</p> : (
            <div className="row fit">
              <button className="secondary" onClick={() => setEditing(true)}>Edit</button>
              {owner && <Link className="button secondary" to={`/people/${id}/merge`}>Merge with another one</Link>}
              <button className="link danger" onClick={remove}>Delete</button>
            </div>
          )}
          {owner && !company && FEATURES.oldRecords && <p><Link className="big-link" to={`/people/${id}/everything`}>Everything about this person</Link></p>}
          <ErrorText>{problem}</ErrorText>
        </section>
        <div className="stack">
          {company && (
            <section>
              <h2>Contacts</h2>
              {contact.people.length === 0 && <p className="muted">No contacts yet. Add one here, or edit a contact and choose this company.</p>}
              <ul className="list">
                {contact.people.map((p) => (
                  <li key={p.id}><Link className="item" to={`/people/${p.id}`}><strong>{p.name}</strong><span>{p.phones.map(displayPhone).join(", ")}</span></Link></li>
                ))}
              </ul>
              <button type="button" className="link" onClick={() => navigate("/people/new", { note: { company: { id, name: contact.name } } })}>+ New contact at this company</button>
            </section>
          )}
          <section>
            <h2>Jobs</h2>
            <ContactJobs contactId={contact.id} />
          </section>
        </div>
      </div>
      <details>
        <summary>History</summary>
        <History key={JSON.stringify(contact)} id={id} />
      </details>
      {FEATURES.contactPush && (
        <div className="card stack small">
          <SyncLine
            contactId={contact.id}
            system="zoho-books"
            label="Zoho Books"
            notYet="Not in Zoho Books yet. It is sent automatically when a Quote or invoice needs it."
            status={contact.sync?.zohoBooks ?? null}
            onChange={(zohoBooks) => setContact({ ...contact, sync: { zohoBooks } })}
          />
        </div>
      )}
    </Page>
  );
}

const when = (ms: number) =>
  new Date(ms).toLocaleString("en-ZA", { timeZone: "Africa/Johannesburg", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

/** Who added or changed a contact here, and what it was before. */
function History({ id }: { id: string }) {
  const { data, waiting } = useLoad<{ at: number; by: string; note: string }[]>(`/contacts/${id}/history`, "Couldn't load the history.");
  if (!data) return waiting;
  if (data.length === 0) return <p className="muted">Nothing changed here yet.</p>;
  return (
    <ol className="timeline">
      {data.map((e, i) => <li key={i}><span className="muted small">{when(e.at)}, {e.by}</span><div className="notes">{e.note}</div></li>)}
    </ol>
  );
}

/** Whether this Contact is in one outside system, how the last push went, and a button to send or retry. */
function SyncLine({
  contactId, system, label, notYet, status, onChange,
}: {
  contactId: string; system: "zoho-books"; label: string; notYet: string; status: SyncStatus | null; onChange: (s: SyncStatus) => void;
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
      {status?.status !== "pending" && (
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
  invalid_phone: "One of the phone numbers isn't valid. Check it, or save it as it is. A number from another country starts with + and the country code.",
  invalid_email: "That email address doesn't look right.",
  kind_and_name_required: "Enter a name.",
  change_in_bigin: "This contact comes from Bigin. Change it there.",
  company_not_found: "That company isn't there any more. Choose one again.",
  company_has_people: "This company still has contacts, so it can't become a person.",
  contact_has_jobs: "This one is on a job, so it can't be deleted.",
  contact_has_messages: "A job's history has a message to this one, so it can't be deleted.",
  notes_too_long: "The notes are too long. Make them shorter.",
};

const EMPTY: Details = { kind: "person", name: "", phones: [], email: null, addresses: [{ line: "", suburb: "" }] };

/** Edits a contact, or adds one, at /people/new or while a new job is filled in. `find` is the number or name that was searched for. */
export function ContactForm({
  initial: given,
  title,
  find,
  onCancel,
  onSaved,
}: {
  /** What to start with. Without an id it is somebody new. */
  initial?: Details & { id?: string };
  title?: string;
  find?: string;
  onCancel?: () => void;
  onSaved?: (c: Contact, warnings: Warning[]) => void;
}) {
  const { find: searched, query, note } = useAddress();
  const known = find ?? searched;
  const at = given || onSaved ? undefined : (note as { company?: { id: string; name: string } } | undefined)?.company;
  const initial: Details & { id?: string } = given ?? { ...EMPTY, kind: query.get("kind") === "company" ? "organisation" : "person", company: at ?? null, ...(looksLikePhone(known) ? { phones: [known] } : { name: known }) };
  const [kind, setKind] = useState(initial.kind);
  const [name, setName] = useState(initial.name);
  const [phones, setPhones] = useState(initial.phones.length ? initial.phones.map(displayPhone) : [""]);
  const [email, setEmail] = useState(initial.email ?? "");
  const [line, setLine] = useState(initial.addresses[0]?.line ?? "");
  const [suburb, setSuburb] = useState(initial.addresses[0]?.suburb ?? "");
  const [notes, setNotes] = useState(initial.notes ?? "");
  const [company, setCompany] = useState(initial.company ?? null);
  const isCompany = kind === "organisation";
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [oddNumber, setOddNumber] = useState(false);

  async function save(e?: FormEvent) {
    e?.preventDefault();
    setBusy(true);
    setError(null);
    const body = {
      kind,
      name,
      phones: phones.filter((p) => p.trim()),
      keepNumbers: !e, // "Save it as it is"
      email: email || null,
      addresses: [{ line, suburb }, ...initial.addresses.slice(1)],
      notes,
      companyId: company?.id ?? null,
    };
    try {
      const res = initial.id
        ? await api<{ contact: Contact; warnings: Warning[] }>("PATCH", `/contacts/${initial.id}`, body)
        : await api<{ contact: Contact; warnings: Warning[] }>("POST", "/contacts", body);
      say(`${res.contact.name} is saved`);
      if (onSaved) onSaved(res.contact, res.warnings);
      else navigate(`/people/${res.contact.id}`, { replace: true, note: { duplicates: res.warnings } });
    } catch (err) {
      setError(explain(err, "Couldn't save the contact.", ERRORS));
      setOddNumber(err instanceof ApiError && err.code === "invalid_phone");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Page title={title ?? `${initial.id ? "Edit" : "New"} ${isCompany ? "company" : "contact"}`} back={onCancel ? undefined : { to: "/people", label: "People" }}>
    <form onSubmit={save} className="stack form">
      <div className="chips" role="group" aria-label="Kind of contact">
        <button type="button" aria-pressed={kind === "person"} onClick={() => setKind("person")}>Person</button>
        <button type="button" aria-pressed={kind === "organisation"} onClick={() => setKind("organisation")}>Company</button>
      </div>
      <label>
        {isCompany ? "Company name" : "Name"}
        <input required value={name} onChange={(e) => setName(e.target.value)} autoFocus />
      </label>
      {phones.map((p, i) => (
        <label key={i}>
          {i === 0 ? (isCompany ? "Phone" : "WhatsApp number") : i === 1 ? "Other phone" : `Phone ${i + 1}`}
          <input type="tel" inputMode="tel" value={p} onChange={(e) => setPhones(phones.map((x, j) => (j === i ? e.target.value : x)))} />
        </label>
      ))}
      <button type="button" className="link" onClick={() => setPhones([...phones, ""])}>+ Another phone number</button>
      <label>
        {isCompany ? "Email for quotes and invoices" : "Email"}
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
      {!isCompany && <CompanyPicker chosen={company} onChange={setCompany} />}
      <label>
        Notes
        <textarea rows={3} maxLength={5000} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </label>
      <PrivateNumberNote text={notes} />
      <ErrorText>{error}</ErrorText>
      {error && oddNumber && <button type="button" className="secondary" disabled={busy} onClick={() => save()}>Save it as it is</button>}
      <div className="row">
        <button type="button" className="secondary" onClick={onCancel ?? (() => navigate("/people", { replace: true }))}>Cancel</button>
        <button disabled={busy}>{busy ? "Saving…" : "Save"}</button>
      </div>
    </form>
    </Page>
  );
}

/** The company that a contact belongs to, if any. */
function CompanyPicker({ chosen, onChange }: { chosen: { id: string; name: string } | null; onChange: (c: { id: string; name: string } | null) => void }) {
  const [q, setQ] = useState("");
  const found = useFound("organisation", q);
  if (chosen)
    return (
      <p>
        <strong>Company:</strong> {chosen.name} <button type="button" className="link inline" onClick={() => onChange(null)}>Take out of this company</button>
      </p>
    );
  return (
    <div className="stack">
      <label>
        Company, if there is one
        <input type="search" value={q} placeholder="Name, phone number or email" onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }} onChange={(e) => setQ(e.target.value)} />
      </label>
      {found && found.length > 0 && (
        <ul className="list">
          {found.slice(0, 8).map((c) => <li key={c.id}><button type="button" className="link" onClick={() => { onChange({ id: c.id, name: c.name }); setQ(""); }}>{c.name}</button></li>)}
        </ul>
      )}
      {found?.length === 0 && <p className="muted" role="status">No matching company. Save the contact, and add the company under People.</p>}
    </div>
  );
}

/** What a search of one kind finds, shortly after the last letter. Null while there is nothing to look for. */
function useFound(kind: Kind, q: string): Listed[] | null {
  const [found, setFound] = useState<{ q: string; contacts: Listed[] } | null>(null);
  useEffect(() => {
    if (q.trim().length < 2) return setFound(null);
    let left = false;
    const show = (contacts: Listed[]) => { if (!left) setFound({ q, contacts }); };
    const t = setTimeout(() => api<PeoplePage>("GET", `/contacts/list?kind=${kind}&q=${encodeURIComponent(q.trim())}`).then((r) => show(r.contacts), () => show([])), 150);
    return () => { left = true; clearTimeout(t); };
  }, [kind, q]);
  return found?.q === q ? found.contacts : null;
}

/** Two contacts that are the same, at /people/:id/merge. Only for the owner. */
export function MergeContact({ id }: { id: string }) {
  const { data: here, waiting } = useLoad<OpenContact>(`/contacts/${id}`, "Couldn't load the contact.");
  const [q, setQ] = useState("");
  const [other, setOther] = useState<Contact | null>(null);
  const found = useFound(here?.kind ?? "person", q)?.filter((c) => c.id !== id);
  const back = { to: `/people/${id}`, label: here?.name ?? "Contact" };
  if (!here) return <Page title="Merge" back={back}>{waiting}</Page>;
  const one = here.kind === "organisation" ? "company" : "person";
  if (other) return <MergeForm key={other.id} here={here} other={other} back={back} onOther={() => setOther(null)} />;
  return (
    <Page title="Merge" sub={`When ${here.name} is in the app twice`} back={back}>
      <label className="form">
        Find the other one
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Phone number, name or email" autoFocus />
      </label>
      {found && found.length > 0 && (
        <ul className="list">
          {found.map((c) => (
            <li key={c.id}>
              <button type="button" className="link" disabled={c.fromBigin} onClick={() => setOther(c)}>
                {c.name}<br /><span className="muted small">{[c.phones.map(displayPhone).join(", "), whereabouts(c), many(c.jobs, "job"), c.fromBigin && "comes from Bigin, so merge it there"].filter(Boolean).join(", ")}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {found?.length === 0 && <p className="muted" role="status">No other {one} found.</p>}
    </Page>
  );
}

function MergeForm({ here, other, back, onOther }: { here: Contact; other: Contact; back: { to: string; label: string }; onOther: () => void }) {
  const both = [here, other];
  const line = (a: Address) => [a.line, a.suburb].filter(Boolean).join(", ");
  const unlike = <T,>(all: T[], as: (x: T) => string) => all.filter((x, i) => all.findIndex((y) => as(y) === as(x)) === i);
  const [name, setName] = useState(here.name);
  const [email, setEmail] = useState(here.email ?? other.email);
  const [company, setCompany] = useState((here.company ?? other.company)?.id ?? null);
  const phones = unlike(both.flatMap((c) => c.phones), (p) => p);
  const addresses = unlike(both.flatMap((c) => c.addresses), line);
  const [leaveOut, setLeaveOut] = useState<string[]>([]);
  const [notes, setNotes] = useState(unlike(both.flatMap((c) => c.notes ?? []), (n) => n).join("\n"));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const kept = (x: string) => !leaveOut.includes(x);
  const tick = (x: string) => setLeaveOut(kept(x) ? [...leaveOut, x] : leaveOut.filter((y) => y !== x));

  async function merge(e: FormEvent) {
    e.preventDefault();
    if (!confirm(`Merge these two into ${name}? You can't undo this.`)) return;
    setBusy(true);
    try {
      await api("POST", `/contacts/${here.id}/merge`, { other: other.id, keep: { name, email, companyId: company, notes, phones: phones.filter(kept), addresses: addresses.filter((a) => kept(line(a))) } });
      say("They are one now");
      navigate(back.to, { replace: true });
    } catch (err) {
      setError(explain(err, "Couldn't merge them.", ERRORS));
      setBusy(false);
    }
  }

  /** One of the two, or neither when only one of them has it. Nothing to ask when they are the same. */
  function Choice<T extends string>({ legend, values, value, onChange }: { legend: string; values: { value: T; label: string }[]; value: T | null; onChange: (v: T) => void }) {
    const choices = unlike(values, (v) => v.value);
    if (choices.length === 0) return null;
    return (
      <fieldset className="stack">
        <legend>{legend}</legend>
        {choices.map((v) => <label key={v.value} className="checkbox"><input type="radio" name={legend} checked={value === v.value} onChange={() => onChange(v.value)} />{v.label}</label>)}
      </fieldset>
    );
  }
  const Ticks = ({ legend, values }: { legend: string; values: { value: string; label: string }[] }) =>
    values.length === 0 ? null : (
      <fieldset className="stack">
        <legend>{legend}</legend>
        {values.map((v) => <label key={v.value} className="checkbox"><input type="checkbox" checked={kept(v.value)} onChange={() => tick(v.value)} />{v.label}</label>)}
      </fieldset>
    );

  return (
    <Page title="Merge" sub="Choose what to keep" back={back}>
      <form className="stack form" onSubmit={merge}>
        <div className="two-col">
          {both.map((c) => (
            <section key={c.id} className="card">
              <strong>{c.name}</strong>
              <p className="muted small">{[...c.phones.map(displayPhone), c.email, ...c.addresses.map(line), c.company?.name].filter(Boolean).join(", ") || "No details"}</p>
            </section>
          ))}
        </div>
        {Choice({ legend: "Name", values: both.map((c) => ({ value: c.name, label: c.name })), value: name, onChange: setName })}
        {Ticks({ legend: here.kind === "person" ? "Phone numbers, the WhatsApp number first" : "Phone numbers", values: phones.map((p) => ({ value: p, label: displayPhone(p) })) })}
        {Choice({ legend: "Email", values: both.flatMap((c) => (c.email ? [{ value: c.email, label: c.email }] : [])), value: email, onChange: setEmail })}
        {Ticks({ legend: "Addresses", values: addresses.map((a) => ({ value: line(a), label: line(a) })) })}
        {Choice({ legend: "Company", values: both.flatMap((c) => (c.company ? [{ value: c.company.id, label: c.company.name }] : [])), value: company, onChange: setCompany })}
        <label>
          Notes
          <textarea rows={3} maxLength={5000} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </label>
        <PrivateNumberNote text={notes} />
        <p className="note">All jobs, messages{here.kind === "organisation" ? ", contacts" : ""} and history of {other.name} move to this one, and the other one goes. The history keeps what it was. You can't undo this.</p>
        <ErrorText>{error}</ErrorText>
        <div className="row">
          <button type="button" className="secondary" onClick={onOther}>Choose another one</button>
          <button disabled={busy}>{busy ? "Merging…" : "Merge them"}</button>
        </div>
      </form>
    </Page>
  );
}
