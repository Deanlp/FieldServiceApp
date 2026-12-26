import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { displayPhone } from "../domain/phone";
import { api } from "./api";
import type { Address, Contact } from "./Contacts";
import type { Job, Partner } from "./Jobs";
import { ErrorText, explain, PrivateNumberNote, say } from "./ui";

type Picklists = { applianceType: string[]; brand: string[]; faultCategory: string[] };
type ListKey = keyof Picklists;
const LIST_ROUTE: Record<ListKey, string> = { applianceType: "appliance-type", brand: "brand", faultCategory: "fault-category" };

export const ERRORS: Record<string, string> = {
  partner_not_available: "That partner has been switched off. Choose another one.",
  warranty_partner_required: "SMEG warranty needs a partner that joins the monthly claim.",
  appliance_type_required: "Choose the appliance type.",
  reported_fault_required: "Describe the reported fault.",
  service_address_required: "Enter the street address or suburb.",
  invalid_purchase_date: "The purchase date isn't a real date.",
  customer_not_found: "The person at the address couldn't be found. Choose one again.",
  unknown_appliance_type: "Choose the appliance type from the list.",
  too_long: "One of these is too long. Make it shorter.",
  job_not_open: "This job is closed. Open it again to change it.",
  payer_not_found: "The billing contact couldn't be found. Choose one again.",
  reason_required: "Choose a reason.",
  note_required: "Say why it is opened again.",
  change_in_bigin: "This job comes from Bigin. Change it there, or press Work on this job here.",
  serial_and_purchase_date_required: "Add the serial number and purchase date under SMEG warranty first. SMEG rejects claims without them.",
};

export function PicklistSelect({
  label, list, value, onChange, lists, onListsChange, required, mark,
}: {
  label: string; list: ListKey; value: string; onChange: (v: string) => void; lists: Picklists; onListsChange: () => Promise<void>; required?: boolean; mark?: ReactNode;
}) {
  return (
    <label>
      {label}{mark}
      <select
        required={required}
        value={value}
        onChange={async (e) => {
          if (e.target.value !== "__add") return onChange(e.target.value);
          const added = prompt(`Add a new ${label.toLowerCase()}`)?.trim();
          if (!added) return;
          try {
            const res = await api<{ value: string }>("POST", `/picklists/${LIST_ROUTE[list]}`, { value: added });
            await onListsChange();
            onChange(res.value);
          } catch (err) {
            say(explain(err, `Couldn't add "${added}".`));
          }
        }}
      >
        <option value="">{required ? "Choose…" : "—"}</option>
        {value && !lists[list].includes(value) && <option>{value}</option>}
        {lists[list].map((v) => (
          <option key={v} value={v}>{v}</option>
        ))}
        <option value="__add">+ Add new…</option>
      </select>
    </label>
  );
}

/** What the forms of a job let a person choose from. */
export function useLists() {
  const [lists, setLists] = useState<Picklists>({ applianceType: [], brand: [], faultCategory: [] });
  const [partners, setPartners] = useState<Partner[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const reload = () => api<Picklists>("GET", "/picklists").then(setLists);
  useEffect(() => {
    Promise.all([reload(), api<Partner[]>("GET", "/partners").then(setPartners)]).catch((err) => setProblem(explain(err, "Couldn't load the lists to choose from.")));
  }, []);
  return { lists, partners, reload, problem };
}

/** Somebody who was picked for a job, with enough to see that it is the right one. */
export interface Chosen {
  id: string;
  name: string;
  phone: string | null;
  company: string | null;
  /** Left out when they come from a job, which has an address of its own. */
  addresses?: Address[];
}
export const asChosen = (c: Contact): Chosen => ({ id: c.id, name: c.name, phone: c.phones[0] ?? null, company: c.company?.name ?? null, addresses: c.addresses });
export const inOneLine = (a: Address) => [a.line, a.suburb].filter(Boolean).join(", ");
const about = (c: Chosen) => [c.phone && displayPhone(c.phone), c.company ?? c.addresses?.[0]?.suburb].filter(Boolean).join(", ");

/** One of the two contacts of a job, and a search for another one. `other` is the person it usually is. With `onAdd`, somebody new can be added. */
export function ContactPicker({ label, find, chosen, other, onChange, onAdd }: { label: string; find: string; chosen: Chosen | null; other?: Chosen; onChange: (c: Chosen) => void; onAdd?: (find: string) => void }) {
  const [q, setQ] = useState("");
  const [found, setFound] = useState<{ q: string; contacts: Contact[] } | null>(null);
  useEffect(() => {
    if (q.trim().length < 2) return setFound(null);
    let left = false;
    const show = (contacts: Contact[]) => { if (!left) setFound({ q, contacts }); };
    const t = setTimeout(() => api<Contact[]>("GET", `/contacts?q=${encodeURIComponent(q)}`).then(show, () => show([])), 150);
    return () => { left = true; clearTimeout(t); };
  }, [q]);
  const none = found !== null && found.q === q && found.contacts.length === 0;

  return (
    <div className="stack">
      {chosen && (
        <p>
          <strong>{label}:</strong> {chosen.name}{" "}
          {other && other.id !== chosen.id && <button type="button" className="link inline" onClick={() => onChange(other)}>Use {other.name}</button>}
          {about(chosen) && <><br /><span className="muted small">{about(chosen)}</span></>}
        </p>
      )}
      <label>
        {find}
        <input type="search" value={q} onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }} onChange={(e) => setQ(e.target.value)} placeholder="Phone number, name or email" />
      </label>
      {found && found.contacts.length > 0 && (
        <ul className="list">
          {found.contacts.map((c) => (
            <li key={c.id}><button type="button" className="link" onClick={() => { onChange(asChosen(c)); setQ(""); }}>{c.name}<br /><span className="muted small">{about(asChosen(c))}</span></button></li>
          ))}
        </ul>
      )}
      {none && <p className="muted" role="status">No matching contact.</p>}
      {onAdd && (!chosen || q.trim()) && <button type="button" className="secondary" onClick={() => onAdd(q.trim())}>New contact{none ? ` for ${q.trim()}` : ""}</button>}
    </div>
  );
}

/** Who pays before the visit. A Warranty Job is one that joins the monthly claim, so its partner has to join it. */
export type Fee = "client" | "partner" | "warranty";
export const feeFields = (fee: Fee) => ({ warranty: fee === "warranty", feeBeforeVisit: fee === "client" });

export function FeeSelect({ value, onChange, partner, mark }: { value: Fee | ""; onChange: (fee: Fee) => void; partner?: Pick<Partner, "joinsSmegClaim">; mark?: ReactNode }) {
  return (
    <label>
      Assessment fee{mark}
      <select required value={value} onChange={(e) => onChange(e.target.value as Fee)}>
        {value === "" && <option value="">Choose…</option>}
        <option value="client">Client pays before the visit</option>
        <option value="partner">None, partner job</option>
        <option value="warranty" disabled={!partner?.joinsSmegClaim && value !== "warranty"}>None, SMEG warranty</option>
      </select>
    </label>
  );
}

interface EditProps {
  job: Job;
  onSaved: (job: Job) => void;
  onCancel: () => void;
}

/** The frame of the three forms on the job page. Only what is different goes to the server, so that two people can change different things. */
function EditForm({ job, onSaved, onCancel, problem, before, after, children }: EditProps & { problem?: string | null; before: Record<string, unknown>; after: Record<string, unknown>; children: ReactNode }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function save(e: FormEvent) {
    e.preventDefault();
    const changed = Object.fromEntries(Object.entries(after).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(before[key])));
    if (Object.keys(changed).length === 0) return onCancel();
    setBusy(true);
    setError(null);
    try {
      onSaved(await api<Job>("PATCH", `/jobs/${job.id}`, changed));
    } catch (err) {
      setError(explain(err, "Couldn't save it.", ERRORS));
      setBusy(false);
    }
  }
  return (
    <form className="stack" onSubmit={save}>
      {children}
      <ErrorText>{error ?? problem}</ErrorText>
      <div className="row">
        <button type="button" className="secondary" onClick={onCancel}>Cancel</button>
        <button disabled={busy}>{busy ? "Saving…" : "Save"}</button>
      </div>
    </form>
  );
}

export function ProblemForm(props: EditProps) {
  const { job } = props;
  const { lists, reload, problem } = useLists();
  const before = { reportedFault: job.reportedFault, faultCategory: job.faultCategory ?? "" };
  const [now, setNow] = useState(before);
  return (
    <EditForm {...props} problem={problem} before={before} after={now}>
      <label>
        Problem
        <textarea required autoFocus rows={4} value={now.reportedFault} onChange={(e) => setNow({ ...now, reportedFault: e.target.value })} />
      </label>
      <PrivateNumberNote text={now.reportedFault} />
      <PicklistSelect label="Fault category" list="faultCategory" value={now.faultCategory} onChange={(faultCategory) => setNow({ ...now, faultCategory })} lists={lists} onListsChange={reload} />
    </EditForm>
  );
}

export function ApplianceForm(props: EditProps) {
  const a = props.job.appliance;
  const { lists, reload, problem } = useLists();
  const before = { type: a.type, brand: a.brand ?? "", model: a.model ?? "", serialNumber: a.serialNumber ?? "", purchaseDate: a.purchaseDate ?? "" };
  const [now, setNow] = useState(before);
  const set = (change: Partial<typeof now>) => setNow({ ...now, ...change });
  return (
    <EditForm {...props} problem={problem} before={{ appliance: before }} after={{ appliance: now }}>
      <PicklistSelect label="Appliance" list="applianceType" value={now.type} onChange={(type) => set({ type })} lists={lists} onListsChange={reload} required />
      <PicklistSelect label="Make" list="brand" value={now.brand} onChange={(brand) => set({ brand })} lists={lists} onListsChange={reload} />
      <label>Model<input value={now.model} maxLength={100} onChange={(e) => set({ model: e.target.value.toUpperCase() })} /></label>
      <label>Serial number<input value={now.serialNumber} maxLength={100} onChange={(e) => set({ serialNumber: e.target.value.toUpperCase() })} /></label>
      <label>Purchase date<input type="date" value={now.purchaseDate} onChange={(e) => set({ purchaseDate: e.target.value })} /></label>
    </EditForm>
  );
}

/** Who is at the address and where that is, who gets the bill, and which partner sent the job. */
export function PeopleForm(props: EditProps) {
  const { job } = props;
  const { partners, problem } = useLists();
  const [customer, setCustomer] = useState<Chosen>(job.customer);
  const [payer, setPayer] = useState<Chosen>(job.payer);
  const before = {
    customerId: job.customer.id, payerId: job.payer.id, serviceAddress: job.serviceAddress, gateCode: job.gateCode ?? "", payerReference: job.payerReference ?? "",
    partnerId: job.partner?.id ?? "", partnerReference: job.partnerReference ?? "", warranty: job.warranty, feeBeforeVisit: job.feeBeforeVisit,
  };
  const [now, setNow] = useState(before);
  const set = (change: Partial<typeof now>) => setNow({ ...now, ...change });
  const wasFee: Fee = job.warranty ? "warranty" : job.feeBeforeVisit ? "client" : "partner";
  const [fee, setFee] = useState<Fee | "">(wasFee);
  const paid = fee === "" || fee === wasFee ? {} : feeFields(fee);
  const address = now.serviceAddress;
  // Somebody else at the address often means another address. It is offered, and never changed by itself.
  const theirs = customer.id === job.customer.id ? undefined : customer.addresses?.find((a) => inOneLine(a) !== inOneLine(address));
  const choices = job.partner && !partners.some((p) => p.id === job.partner!.id) ? [...partners, job.partner] : partners;
  return (
    <EditForm {...props} problem={problem} before={before} after={{ ...now, ...paid, customerId: customer.id, payerId: payer.id }}>
      <ContactPicker label="At the address" find="Someone else? Find them" chosen={customer} other={job.customer} onChange={setCustomer} />
      <label>Street address<input value={address.line} maxLength={200} onChange={(e) => set({ serviceAddress: { ...address, line: e.target.value } })} /></label>
      <label>Suburb<input value={address.suburb} maxLength={100} onChange={(e) => set({ serviceAddress: { ...address, suburb: e.target.value } })} /></label>
      {theirs && <button type="button" className="link" onClick={() => set({ serviceAddress: theirs })}>Use {inOneLine(theirs)}</button>}
      <label>Gate code<input value={now.gateCode} maxLength={100} autoComplete="off" onChange={(e) => set({ gateCode: e.target.value })} /></label>
      <ContactPicker label="Billing contact" find="Someone else pays? Find them" chosen={payer} other={customer} onChange={setPayer} />
      <label>Billing contact's own number, such as a work order<input value={now.payerReference} maxLength={100} onChange={(e) => set({ payerReference: e.target.value })} /></label>
      <label>
        Partner
        <select
          value={now.partnerId}
          onChange={(e) => {
            set({ partnerId: e.target.value });
            if (fee === "warranty" && !choices.find((p) => p.id === e.target.value)?.joinsSmegClaim) setFee("");
          }}
        >
          <option value="">None, came direct</option>
          {choices.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </label>
      <label>Partner number<input value={now.partnerReference} maxLength={100} onChange={(e) => set({ partnerReference: e.target.value })} /></label>
      <FeeSelect value={fee} onChange={setFee} partner={choices.find((p) => p.id === now.partnerId)} />
    </EditForm>
  );
}
