import { useState, type FormEvent } from "react";
import { BOOK_KINDS, type BookKind } from "../domain/book-number";
import { api } from "./api";
import { ErrorText, explain, say, useLoad } from "./ui";

interface BookNumber {
  /** None for the order number of a part, which changes on that part. */
  id: string | null;
  kind: BookKind;
  number: string;
}
const ERRORS = { already_there: "That number is on this job already.", too_long: "That's too long for a number. It can have up to 60 characters.", number_required: "Type the number." };

/** The numbers of a job's quotes, invoices and purchase orders in Zoho Books. They are typed by hand, and closing never asks for them. */
export function BooksSection({ jobId, canChange, onChanged }: { jobId: string; canChange: boolean; onChanged: () => void }) {
  const { data: numbers, setData, waiting } = useLoad<BookNumber[]>(`/jobs/${jobId}/books`, "Couldn't load the numbers.");
  const [adding, setAdding] = useState(false);
  const [kind, setKind] = useState<BookKind>("Quote");
  const [number, setNumber] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(work: () => Promise<BookNumber[]>, saved: string) {
    setBusy(true);
    setError(null);
    try {
      setData(await work());
      setAdding(false);
      setNumber("");
      say(saved);
      onChanged();
    } catch (err) {
      setError(explain(err, "Couldn't save that.", ERRORS));
    } finally {
      setBusy(false);
    }
  }
  const add = (e: FormEvent) => {
    e.preventDefault();
    void run(() => api("POST", `/jobs/${jobId}/books`, { kind, number }), `${kind} number added`);
  };
  const remove = (n: BookNumber) => {
    if (confirm(`Take ${n.kind.toLowerCase()} ${n.number} off this job? It stays in Zoho Books.`)) void run(() => api("DELETE", `/jobs/${jobId}/books/${n.id}`), `${n.kind} number removed`);
  };

  return (
    <section>
      <h2>Zoho Books</h2>
      {waiting}
      {numbers?.length === 0 && <p className="muted">No numbers yet.</p>}
      <ul className="list">
        {numbers?.map((n) => (
          <li key={n.id ?? n.number}>
            <div>
              {n.kind} <strong>{n.number}</strong>
              {!n.id && <div className="muted small">From the parts</div>}
            </div>
            {canChange && n.id && <button className="link" aria-label={`Remove ${n.kind.toLowerCase()} ${n.number}`} disabled={busy} onClick={() => remove(n)}>Remove</button>}
          </li>
        ))}
      </ul>
      {canChange && !adding && <button className="link" onClick={() => setAdding(true)}>Add a number</button>}
      {adding && (
        <form className="stack" onSubmit={add}>
          <div className="two-col">
            <label>What it is<select value={kind} onChange={(e) => setKind(e.target.value as BookKind)}>{BOOK_KINDS.map((k) => <option key={k}>{k}</option>)}</select></label>
            <label>Number<input required maxLength={60} autoComplete="off" autoCapitalize="characters" value={number} onChange={(e) => setNumber(e.target.value)} /></label>
          </div>
          <div className="row">
            <button type="button" className="secondary" onClick={() => { setAdding(false); setError(null); }}>Cancel</button>
            <button disabled={busy}>{busy ? "Saving…" : "Add"}</button>
          </div>
        </form>
      )}
      <ErrorText>{error}</ErrorText>
    </section>
  );
}
