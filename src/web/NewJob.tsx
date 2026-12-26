import { useState, type FormEvent } from "react";
import { jobRef } from "../domain/job-number";
import { displayPhone } from "../domain/phone";
import { api } from "./api";
import { ContactForm, type Address, type Contact, type Warning } from "./Contacts";
import { asChosen, ContactPicker, ERRORS, FeeSelect, feeFields, inOneLine, PicklistSelect, useLists, type Chosen, type Fee } from "./JobEdit";
import type { Job } from "./Jobs";
import { navigate, useAddress } from "./router";
import { FromMessage, NamedInMessage, ReadMessage, type Named, type ReadNote } from "./ReadMessage";
import { SeenBeforeTyped } from "./SeenBefore";
import { ErrorText, explain, Page, PrivateNumberNote, say, StatusPill, useLoad } from "./ui";

/** What a new job starts with: nothing, a contact, or the people and the address of another job. */
interface Start {
  customer: Chosen | null;
  /** Null when it is the same person. */
  payer: Chosen | null;
  address: Address;
  gateCode: string;
}
const NOTHING: Start = { customer: null, payer: null, address: { line: "", suburb: "" }, gateCode: "" };

/** A new job, at /jobs/new. With ?like=AR9010 it is for another appliance at the address of that job. */
export function NewJob() {
  const like = useAddress().query.get("like");
  return like ? <SameAddress key={like} like={like} /> : <NewJobForm start={NOTHING} back={{ to: "/jobs", label: "Jobs" }} />;
}

/** A new job for one contact, at /people/:id/new-job. */
export function NewJobFor({ contactId }: { contactId: string }) {
  const { data, waiting } = useLoad<Contact>(`/contacts/${contactId}`, "Couldn't load the contact.");
  const back = { to: `/people/${contactId}`, label: data?.name ?? "Contact" };
  if (!data) return <Page title="New job" back={back}>{waiting}</Page>;
  return <NewJobForm start={{ ...NOTHING, customer: asChosen(data), address: data.addresses[0] ?? NOTHING.address }} back={back} />;
}

function SameAddress({ like }: { like: string }) {
  const { data: job, waiting } = useLoad<Job>(`/jobs/${encodeURIComponent(like)}`, "Couldn't load the other job.");
  const back = { to: `/jobs/${like}`, label: like };
  if (!job) return <Page title="New job" back={back}>{waiting}</Page>;
  const start = { customer: job.customer, payer: job.payer.id === job.customer.id ? null : job.payer, address: job.serviceAddress, gateCode: job.gateCode ?? "" };
  return <NewJobForm start={start} sub={`Another appliance at the address of ${jobRef(job.number)}`} back={back} />;
}

interface Alike {
  number: number;
  status: string;
  appliance: string;
  customerName: string;
  samePartnerNumber: boolean;
}
const EMPTY = { partnerId: "", partnerReference: "", type: "", brand: "", model: "", serialNumber: "", reportedFault: "", purchaseDate: "", faultCategory: "", payerReference: "" };

function NewJobForm({ start, sub, back }: { start: Start; sub?: string; back: { to: string; label: string } }) {
  const { lists, partners, reload: loadLists, problem } = useLists();
  const address = useAddress();
  /** Which of the two people is being added. It is a step of its own for the Back button, and everything filled in here stays. */
  const { adding, named } = (address.note ?? {}) as { adding?: "customer" | "payer"; named?: boolean };

  const [customer, setCustomer] = useState(start.customer);
  const [payer, setPayer] = useState(start.payer);
  const [samePayer, setSamePayer] = useState(start.payer === null);
  const [place, setPlace] = useState(start.address);
  /** The address that a contact brought along, which goes again with that contact unless somebody changed it. */
  const [brought, setBrought] = useState(start.customer?.addresses ? inOneLine(start.address) : "");
  const [gateCode, setGateCode] = useState(start.gateCode);
  const [now, setNow] = useState(EMPTY);
  const set = (change: Partial<typeof now>) => setNow({ ...now, ...change });
  const [chosenFee, setFee] = useState<Fee | null>(null);
  const [more, setMore] = useState(false);
  const [shared, setShared] = useState<Partial<Record<"customer" | "payer", Warning[]>>>({});
  const [alike, setAlike] = useState<{ asked: string; jobs: Alike[] } | null>(null);
  const canRead = useLoad<{ on: boolean }>("/job-reader").data?.on ?? false;
  const [message, setMessage] = useState("");
  /** What a pasted message filled in. A field with another value by now was changed by a person. */
  const [read, setRead] = useState<Partial<Record<keyof typeof now | "customer" | "payer" | "customerName" | "payerName" | "place" | "gateCode" | "fee", string>>>({});
  const [others, setOthers] = useState<Partial<Record<"customer" | "payer", Named>>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const partner = partners.find((p) => p.id === now.partnerId);
  // Nobody has to choose for a direct job or an ordinary partner. A partner of the monthly claim can be either, so there somebody does.
  const fee = chosenFee ?? (!now.partnerId ? "client" : partner?.joinsSmegClaim ? "" : "partner");
  /** What decides whether a job looks like one that is there already. */
  const looksLike = { customerId: customer?.id, partnerId: now.partnerId, partnerReference: now.partnerReference, appliance: { type: now.type } };
  const warned = alike?.asked === JSON.stringify(looksLike) ? alike.jobs : [];

  function chooseCustomer(c: Chosen) {
    setCustomer(c);
    setOthers({ ...others, customer: undefined });
    if (inOneLine(place) !== brought) return;
    const theirs = c.addresses?.[0] ?? NOTHING.address;
    setPlace(theirs);
    setBrought(inOneLine(theirs));
  }
  function choosePayer(c: Chosen) {
    setPayer(c);
    setOthers({ ...others, payer: undefined });
  }
  const choose = { customer: chooseCustomer, payer: choosePayer };

  /** Fills in what a message says. What an earlier message filled in goes, and what a person filled in stays where this one says nothing. */
  function fillIn(r: ReadNote) {
    const next = { ...now };
    const said = { partnerId: r.partnerId, partnerReference: r.partnerReference, type: r.applianceType, brand: r.brand, model: r.model?.toUpperCase() ?? null, serialNumber: r.serialNumber?.toUpperCase() ?? null, reportedFault: r.problem };
    for (const key of Object.keys(said) as (keyof typeof said)[]) next[key] = said[key] ?? (now[key] === read[key] ? "" : now[key]);
    setNow(next);
    setFee(r.fee);
    setGateCode(r.gateCode ?? (gateCode === read.gateCode ? "" : gateCode));

    const at = r.customers.length === 1 ? asChosen(r.customers[0]!) : null;
    const person = at ?? (customer?.id === read.customer ? null : customer);
    const theirs = at?.addresses?.[0];
    const where = r.street || r.suburb ? { line: r.street ?? "", suburb: r.suburb ?? "" } : null;
    setCustomer(person);
    if (where) setPlace(where);
    else if ([brought, read.place].includes(inOneLine(place))) setPlace(theirs ?? NOTHING.address);
    setBrought(!where && theirs ? inOneLine(theirs) : "");

    const paying = r.billingName !== null || r.billingPhone !== null;
    const payerFound = r.payers.length === 1 ? asChosen(r.payers[0]!) : null;
    const same = paying ? payerFound !== null && payerFound.id === at?.id : samePayer || others.payer !== undefined || (payer !== null && payer.id === read.payer);
    setSamePayer(same);
    setPayer(same ? null : (payerFound ?? (payer?.id === read.payer ? null : payer)));

    setShared({});
    setAlike(null);
    setOthers({
      customer: at || !(r.name || r.phone) ? undefined : { name: r.name, phone: r.phone, sharing: r.customers.map(asChosen) },
      payer: payerFound || !paying ? undefined : { name: r.billingName, phone: r.billingPhone, sharing: r.payers.map(asChosen) },
    });
    const filled = { ...said, customer: at?.id, customerName: r.name, payer: same ? null : payerFound?.id, payerName: r.billingName, place: where && inOneLine(where), gateCode: r.gateCode, fee: r.fee };
    setRead(Object.fromEntries(Object.entries(filled).filter(([, value]) => value)));
  }
  const mark = (key: keyof typeof read, value: string | null | undefined) => <FromMessage on={read[key] !== undefined && read[key] === value} />;
  /** A number can have gone to somebody else, so it says so when the names differ. */
  function found(who: "customer" | "payer", chosen: Chosen | null) {
    if (!chosen || read[who] !== chosen.id) return null;
    const name = read[`${who}Name`];
    return <p><FromMessage on /> <span className="muted small">Found by the phone number.{name && name !== chosen.name && ` The message says ${name}.`}</span></p>;
  }

  async function useOther(who: "customer" | "payer", id: string) {
    try {
      choose[who](asChosen(await api<Contact>("GET", `/contacts/${id}`)));
      setShared({ ...shared, [who]: undefined });
    } catch (err) {
      setError(explain(err, "Couldn't load the contact."));
    }
  }

  if (adding)
    return (
      <ContactForm
        title={adding === "customer" ? "New contact at the address" : "New billing contact"}
        find={address.find}
        initial={named ? { kind: "person", name: others[adding]?.name ?? "", phones: [others[adding]?.phone ?? ""].filter(Boolean), email: null, addresses: [adding === "customer" ? place : NOTHING.address] } : undefined}
        onCancel={() => window.history.back()}
        onSaved={(c, warnings) => {
          choose[adding](asChosen(c));
          setShared({ ...shared, [adding]: warnings });
          window.history.back();
        }}
      />
    );
  const add = (who: "customer" | "payer") => (find: string) => navigate(address.path + window.location.search, { find, note: { adding: who } });
  const addNamed = (who: "customer" | "payer") => () => navigate(address.path + window.location.search, { note: { adding: who, named: true } });

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!customer) return setError("Find the contact at the address, or add a new one.");
    if (!samePayer && !payer) return setError("Find the billing contact, or tick that it is the same person.");
    if (!fee) return setError("Choose who pays the assessment fee.");
    setBusy(true);
    setError(null);
    try {
      const asked = JSON.stringify(looksLike);
      if (alike?.asked !== asked) {
        const jobs = await api<Alike[]>("POST", "/jobs/alike", looksLike);
        setAlike({ asked, jobs });
        if (jobs.length > 0) return;
      }
      const { type, brand, model, serialNumber, purchaseDate, partnerReference, ...rest } = now;
      const job = await api<Job>("POST", "/jobs", {
        ...rest, ...feeFields(fee), partnerReference: now.partnerId ? partnerReference : "",
        customerId: customer.id, payerId: samePayer ? customer.id : payer!.id, serviceAddress: place, gateCode,
        appliance: { type, brand, model, serialNumber, purchaseDate },
      });
      say(`${jobRef(job.number)} is saved`);
      navigate(`/jobs/${jobRef(job.number)}`, { replace: true });
    } catch (err) {
      setError(explain(err, "Couldn't create the job.", ERRORS));
    } finally {
      setBusy(false);
    }
  }

  const alsoTheirs = customer?.addresses?.filter((a) => inOneLine(a) !== inOneLine(place)) ?? [];
  const alsoSomebodyElses = (who: "customer" | "payer") =>
    shared[who]?.length ? (
      <div className="note" role="status">
        {shared[who]!.map((w) => (
          <p key={w.field + w.contactId}>
            This {w.field === "phone" ? `number (${displayPhone(w.value)})` : `email (${w.value})`} also belongs to {w.contactName}.{" "}
            <button type="button" className="link inline" onClick={() => useOther(who, w.contactId)}>Use {w.contactName}</button>
          </p>
        ))}
      </div>
    ) : null;

  return (
    <Page title="New job" sub={sub ?? (canRead ? "Paste what you got, check it, save it" : undefined)} back={back}>
      <div className={canRead ? "with-paste" : undefined}>
      {canRead && <ReadMessage text={message} onText={setMessage} onRead={fillIn} />}
      <form onSubmit={save} className="stack form">
        <ContactPicker label="Contact at the address" find={customer ? "Someone else? Find them" : "Contact at the address"} chosen={customer} onChange={(c) => { chooseCustomer(c); setShared({ ...shared, customer: undefined }); }} onAdd={add("customer")} />
        {found("customer", customer)}
        <NamedInMessage who={others.customer} onUse={chooseCustomer} onAdd={addNamed("customer")} />
        {alsoSomebodyElses("customer")}
        <fieldset className="stack">
          <legend>Address of this job {mark("place", inOneLine(place))}</legend>
          <div className="row">
            <label>Street address<input value={place.line} maxLength={200} onChange={(e) => setPlace({ ...place, line: e.target.value })} /></label>
            <label>Suburb<input value={place.suburb} maxLength={100} onChange={(e) => setPlace({ ...place, suburb: e.target.value })} /></label>
          </div>
          {alsoTheirs.map((a) => <button key={inOneLine(a)} type="button" className="link" onClick={() => { setPlace(a); setBrought(inOneLine(a)); }}>Use {inOneLine(a)}</button>)}
          {customer && <p className="muted small">Change it here for this job only. {customer.name}'s own address stays as it is.</p>}
        </fieldset>
        <label>Gate code, if there is one{mark("gateCode", gateCode)}<input value={gateCode} maxLength={100} autoComplete="off" onChange={(e) => setGateCode(e.target.value)} /></label>

        <label className="checkbox">
          <input type="checkbox" checked={samePayer} onChange={(e) => setSamePayer(e.target.checked)} />
          Billing contact is the same person
        </label>
        {!samePayer && (
          <>
            <ContactPicker label="Billing contact" find={payer ? "Someone else pays? Find them" : "Billing contact"} chosen={payer} onChange={(c) => { choosePayer(c); setShared({ ...shared, payer: undefined }); }} onAdd={add("payer")} />
            {found("payer", payer)}
            <NamedInMessage who={others.payer} onUse={choosePayer} onAdd={addNamed("payer")} />
            {alsoSomebodyElses("payer")}
          </>
        )}

        <div className="row">
          <label>
            Partner{mark("partnerId", now.partnerId)}
            <select value={now.partnerId} onChange={(e) => { set({ partnerId: e.target.value }); setFee(null); }}>
              <option value="">None, came direct</option>
              {partners.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          {now.partnerId && <label>Partner number{mark("partnerReference", now.partnerReference)}<input value={now.partnerReference} maxLength={100} onChange={(e) => set({ partnerReference: e.target.value })} placeholder="Such as the SMEG ticket" /></label>}
        </div>
        <FeeSelect value={fee} onChange={setFee} partner={partner} mark={mark("fee", chosenFee)} />

        <div className="row">
          <PicklistSelect label="Appliance" mark={mark("type", now.type)} list="applianceType" value={now.type} onChange={(type) => set({ type })} lists={lists} onListsChange={loadLists} required />
          <PicklistSelect label="Make" mark={mark("brand", now.brand)} list="brand" value={now.brand} onChange={(brand) => set({ brand })} lists={lists} onListsChange={loadLists} />
        </div>
        <div className="row">
          <label>Model{mark("model", now.model)}<input value={now.model} maxLength={100} onChange={(e) => set({ model: e.target.value.toUpperCase() })} /></label>
          <label>Serial number{mark("serialNumber", now.serialNumber)}<input value={now.serialNumber} maxLength={100} onChange={(e) => set({ serialNumber: e.target.value.toUpperCase() })} /></label>
        </div>
        <SeenBeforeTyped serial={now.serialNumber} />
        <label>
          Problem{mark("reportedFault", now.reportedFault)}
          <textarea required rows={3} maxLength={5000} value={now.reportedFault} onChange={(e) => set({ reportedFault: e.target.value })} />
        </label>
        <PrivateNumberNote text={now.reportedFault} />

        <button type="button" className="link" aria-expanded={more} onClick={() => setMore(!more)}>{more ? "− Fewer details" : "+ Purchase date, fault category, billing contact's own number"}</button>
        {more && (
          <div className="stack card">
            <label>Purchase date<input type="date" value={now.purchaseDate} onChange={(e) => set({ purchaseDate: e.target.value })} /></label>
            <PicklistSelect label="Fault category" list="faultCategory" value={now.faultCategory} onChange={(faultCategory) => set({ faultCategory })} lists={lists} onListsChange={loadLists} />
            <label>Billing contact's own number, such as a work order<input value={now.payerReference} maxLength={100} onChange={(e) => set({ payerReference: e.target.value })} /></label>
          </div>
        )}

        {warned.length > 0 && (
          <div className="note" role="alert">
            <strong>This may be a job you already have</strong>
            <ul>
              {warned.map((j) => (
                // In a new tab, because everything filled in here would be lost.
                <li key={j.number}>
                  <a href={`/jobs/${jobRef(j.number)}`} target="_blank" rel="noreferrer">{jobRef(j.number)}</a>, {j.customerName}, {j.appliance.toLowerCase()}. {j.samePartnerNumber ? "It has the same partner number." : "It's still open."} <StatusPill status={j.status} />
                </li>
              ))}
            </ul>
          </div>
        )}
        <ErrorText>{error ?? problem}</ErrorText>
        <div className="row">
          <button type="button" className="secondary" onClick={() => navigate(back.to, { replace: true })}>Cancel</button>
          <button disabled={busy}>{busy ? "Saving…" : warned.length > 0 ? "Save it anyway" : "Save the job"}</button>
        </div>
      </form>
      </div>
    </Page>
  );
}
