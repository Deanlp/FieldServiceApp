import { useState } from "react";
import { MAX_NOTE, type NoteFields } from "../domain/job-note";
import { displayPhone } from "../domain/phone";
import { api } from "./api";
import type { Contact } from "./Contacts";
import type { Chosen } from "./JobEdit";
import { ErrorText, explain, PrivateNumberNote } from "./ui";

/** What the server read in a pasted message (ADR 0023). */
export interface ReadNote extends NoteFields {
  customers: Contact[];
  payers: Contact[];
}
/** Somebody in the message who isn't on the form yet. */
export interface Named {
  name: string | null;
  phone: string | null;
  /** The contacts that share this number, when it is more than one. */
  sharing: Chosen[];
}

const ERRORS = {
  note_too_long: `The message is too long. Paste only the part about this job, at most ${MAX_NOTE} characters.`,
  private_number: "Take out the ID, card or bank account number first. The app never needs it, and it can't go to the reading service.",
  reader_not_connected: "Reading a message isn't set up yet. Fill in the form yourself.",
  reader_limit: "That was the last message it can read today. Fill in the form yourself.",
  reader_failed: "Couldn't read the message. Try again, or fill in the form yourself.",
};

/** The box to paste a message into. It only fills in the form beside it: a person checks and saves that. */
export function ReadMessage({ text, onText, onRead }: { text: string; onText: (text: string) => void; onRead: (read: ReadNote) => void }) {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function read() {
    setBusy(true);
    setDone(null);
    setError(null);
    try {
      onRead(await api<ReadNote>("POST", "/job-reader/read", { text }));
      setDone(text);
    } catch (err) {
      setError(explain(err, "Couldn't read the message.", ERRORS));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="stack card paste" aria-label="Fill in from a message">
      <label>
        Email, WhatsApp or phone note
        <textarea rows={9} value={text} onChange={(e) => onText(e.target.value)} placeholder="Paste the message here" />
      </label>
      <PrivateNumberNote text={text} />
      <button type="button" disabled={busy || !text.trim()} onClick={read}>{busy ? "Reading…" : "Fill in the job"}</button>
      <ErrorText>{error}</ErrorText>
      {done !== null && done === text && <p className="note" role="status">Check every field before you save. What the message doesn't say is left empty.</p>}
      <p className="muted small">The message isn't kept. Only what you save on the job stays.</p>
    </section>
  );
}

/** On a field that was filled in from the message, until somebody changes it. */
export const FromMessage = ({ on }: { on: boolean }) => (on ? <span className="tag main from">from the message</span> : null);

/** Who the message names, with the ways to get them on the form. */
export function NamedInMessage({ who, onUse, onAdd }: { who: Named | undefined; onUse: (c: Chosen) => void; onAdd: () => void }) {
  if (!who) return null;
  return (
    <div className="note" role="status">
      <p>
        The message says {[who.name, who.phone && displayPhone(who.phone)].filter(Boolean).join(", ")}.{" "}
        {who.sharing.length > 1 ? "More than one contact has this number. Which one is it?" : who.phone ? "No contact has this number yet." : "It gives no phone number, so look for the name first."}
      </p>
      {who.sharing.map((c) => <button key={c.id} type="button" className="secondary" onClick={() => onUse(c)}>Use {c.name}</button>)}
      <button type="button" className="secondary" onClick={onAdd}>New contact from the message</button>
    </div>
  );
}
