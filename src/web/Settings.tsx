import { useEffect, useState, type FormEvent } from "react";
import { FEATURES } from "../domain/features";
import { MAX_WORDING } from "../domain/message-wording";
import { api, ApiError } from "./api";
import { BaseAddress } from "./Travel";

interface Partner {
  id: string;
  name: string;
  active: boolean;
  showsReleaseForm: boolean;
  joinsSmegClaim: boolean;
}
interface Message {
  key: string;
  label: string;
  to: string;
  fields: string[];
  text: string;
  original: string;
}
interface Data {
  messageName: string;
  fee: string | null;
  coverPeriod: string | null;
  partners: Partner[];
  messages: Message[];
}

const ERRORS: Record<string, string> = {
  message_name_required: "Enter the name for your messages, up to 60 letters.",
  invalid_fee: "Enter the fee as an amount, such as R123 or 123.50.",
  invalid_cover_period: "Enter the cover period in a few words, such as 3 months.",
  partner_name_required: "Enter the partner's name, up to 60 letters.",
  partner_name_taken: "There is already a partner with that name.",
  wording_required: "The message can't be empty.",
  wording_too_long: `Keep the message under ${MAX_WORDING} letters.`,
  unknown_field: "There is a word in square brackets that the app can't fill in. Use only the ones listed.",
};

/** Sends a change and shows the settings that come back. Answers whether it was saved. */
type Save = (method: string, path: string, body: unknown) => Promise<string | null>;

export function Settings() {
  const [data, setData] = useState<Data | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    api<Data>("GET", "/settings").then(setData).catch(() => setFailed(true));
  }, []);
  const save: Save = async (method, path, body) => {
    try {
      setData(await api<Data>(method, `/settings${path}`, body));
      return null;
    } catch (err) {
      return (err instanceof ApiError && ERRORS[err.code]) || "Couldn't save. Check your connection and try again.";
    }
  };

  if (failed) return <p className="error">Couldn't load the settings. Try again.</p>;
  if (!data) return <p className="muted">Loading…</p>;
  return (
    <section className="stack">
      <h2>Settings</h2>
      {(!data.fee || !data.coverPeriod) && (
        <div className="warning">
          <strong>Still to fill in</strong>
          <ul>
            {!data.fee && <li>Assessment fee: until then, messages show [fee] in its place.</li>}
            {!data.coverPeriod && <li>Cover period: until then, "Job finished" leaves that sentence out.</li>}
          </ul>
        </div>
      )}
      <Details key={`${data.messageName}|${data.fee}|${data.coverPeriod}`} data={data} onSave={save} />
      <h3>Partners</h3>
      <ul className="list">
        {data.partners.map((p) => (
          <PartnerRow key={p.id} partner={p} onSave={save} />
        ))}
      </ul>
      <AddPartner onSave={save} />
      <h3>Client messages</h3>
      <p className="muted small">The app fills in the words in square brackets, and puts "{data.messageName}" on its own line under every message. A change shows in the next message.</p>
      {data.messages.map((m) => (
        <Wording key={`${m.key}|${m.text}`} message={m} onSave={save} />
      ))}
      {FEATURES.travelKm && <BaseAddress />}
    </section>
  );
}

function useSaving(onSave: Save) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const send = async (method: string, path: string, body: unknown) => {
    setBusy(true);
    const problem = await onSave(method, path, body);
    setBusy(false);
    setError(problem);
    return problem === null;
  };
  return { error: error && <p className="error" role="alert">{error}</p>, busy, send };
}

function Details({ data, onSave }: { data: Data; onSave: Save }) {
  const [messageName, setMessageName] = useState(data.messageName);
  const [fee, setFee] = useState(data.fee ?? "");
  const [coverPeriod, setCoverPeriod] = useState(data.coverPeriod ?? "");
  const { error, busy, send } = useSaving(onSave);
  const changed = messageName !== data.messageName || fee !== (data.fee ?? "") || coverPeriod !== (data.coverPeriod ?? "");
  return (
    <form className="card stack" onSubmit={(e: FormEvent) => { e.preventDefault(); send("PATCH", "", { messageName, fee, coverPeriod }); }}>
      <label>
        Name in messages
        <input required maxLength={60} value={messageName} onChange={(e) => setMessageName(e.target.value)} />
      </label>
      <label>
        Assessment fee
        <input inputMode="decimal" value={fee} onChange={(e) => setFee(e.target.value)} placeholder="An amount in rand" />
      </label>
      <label>
        Cover period for our work
        <input maxLength={60} value={coverPeriod} onChange={(e) => setCoverPeriod(e.target.value)} placeholder="A number of days or months" />
      </label>
      {error}
      <button disabled={busy || !changed}>{changed ? "Save" : "Saved"}</button>
    </form>
  );
}

function Rules({ release, claim, onRelease, onClaim }: { release: boolean; claim: boolean; onRelease: (v: boolean) => void; onClaim: (v: boolean) => void }) {
  return (
    <>
      <label className="checkbox">
        <input type="checkbox" checked={release} onChange={(e) => onRelease(e.target.checked)} />
        Asks for a photo of the signed release form
      </label>
      <label className="checkbox">
        <input type="checkbox" checked={claim} onChange={(e) => onClaim(e.target.checked)} />
        Warranty jobs join the monthly SMEG claim
      </label>
    </>
  );
}

function PartnerRow({ partner: p, onSave }: { partner: Partner; onSave: Save }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(p.name);
  const [release, setRelease] = useState(p.showsReleaseForm);
  const [claim, setClaim] = useState(p.joinsSmegClaim);
  const { error, busy, send } = useSaving(onSave);
  const open = () => {
    setName(p.name);
    setRelease(p.showsReleaseForm);
    setClaim(p.joinsSmegClaim);
    setEditing(true);
  };
  if (!editing)
    return (
      <li className={p.active ? "" : "inactive"}>
        <div>
          <strong>{p.name}</strong>
          <div className="muted small">
            {[!p.active && "Switched off", p.showsReleaseForm && "Release form", p.joinsSmegClaim && "SMEG claim"].filter(Boolean).join(" · ")}
          </div>
          {error}
        </div>
        <div className="row-actions">
          <button className="secondary" onClick={open}>Edit</button>
          <button className="secondary" disabled={busy} onClick={() => send("PATCH", `/partners/${p.id}`, { active: !p.active })}>{p.active ? "Switch off" : "Switch on"}</button>
        </div>
      </li>
    );
  return (
    <li>
      <form
        className="stack"
        style={{ flex: 1 }}
        onSubmit={async (e) => {
          e.preventDefault();
          if (await send("PATCH", `/partners/${p.id}`, { name, showsReleaseForm: release, joinsSmegClaim: claim })) setEditing(false);
        }}
      >
        <label>
          Partner name
          <input required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <Rules release={release} claim={claim} onRelease={setRelease} onClaim={setClaim} />
        {error}
        <div className="row">
          <button type="button" className="secondary" onClick={() => setEditing(false)}>Cancel</button>
          <button disabled={busy}>Save partner</button>
        </div>
      </form>
    </li>
  );
}

function AddPartner({ onSave }: { onSave: Save }) {
  const [name, setName] = useState("");
  const [release, setRelease] = useState(false);
  const [claim, setClaim] = useState(false);
  const { error, busy, send } = useSaving(onSave);
  return (
    <form
      className="card stack"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!(await send("POST", "/partners", { name, showsReleaseForm: release, joinsSmegClaim: claim }))) return;
        setName("");
        setRelease(false);
        setClaim(false);
      }}
    >
      <label>
        New partner
        <input required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <Rules release={release} claim={claim} onRelease={setRelease} onClaim={setClaim} />
      {error}
      <button disabled={busy}>Add partner</button>
    </form>
  );
}

function Wording({ message: m, onSave }: { message: Message; onSave: Save }) {
  const [text, setText] = useState(m.text);
  const [editing, setEditing] = useState(false);
  const { error, busy, send } = useSaving(onSave);
  return (
    <form className="card stack" onSubmit={(e) => { e.preventDefault(); send("PUT", `/messages/${m.key}`, { text }); }}>
      <div>
        <strong>{m.label}</strong>
        {m.text !== m.original && <span className="tag">Changed</span>}
        <div className="muted small">To: {m.to}</div>
      </div>
      {editing ? (
        <>
          <textarea aria-label={m.label} rows={7} maxLength={MAX_WORDING} value={text} onChange={(e) => setText(e.target.value)} />
          <p className="muted small">You can use {m.fields.map((f) => `[${f}]`).join(", ")}.</p>
          {error}
          <div className="row">
            <button type="button" className="secondary" onClick={() => { setText(m.text); setEditing(false); }}>Cancel</button>
            <button disabled={busy || text === m.text}>Save message</button>
          </div>
          {m.text !== m.original && (
            <button type="button" className="link" disabled={busy} onClick={() => send("PUT", `/messages/${m.key}`, { text: null })}>Use the original wording</button>
          )}
        </>
      ) : (
        <>
          <p className="notes">{m.text}</p>
          <button type="button" className="secondary" onClick={() => setEditing(true)}>Change the wording</button>
        </>
      )}
    </form>
  );
}
