import { useState } from "react";
import { blanks, greetSomebodyElse, MAX_MESSAGE } from "../domain/client-messages";
import { jobRef } from "../domain/job-number";
import { isSaPhone } from "../domain/phone";
import { whatsAppLink } from "../domain/whatsapp";
import { api } from "./api";
import { displayPhone } from "./Contacts";
import { Link, setQuery, useAddress } from "./router";
import { applianceName, ErrorText, explain, Page, Pill, PrivateNumberNote, say, useLoad } from "./ui";

type Role = "atAddress" | "billing";
interface Choices {
  number: number;
  appliance: { type: string; brand: string | null };
  /** The one that fits where the job stands, if any does. */
  suggested: string | null;
  kinds: { key: string; label: string; /** Who it goes to unless the sender chooses otherwise. */ to: Role[] }[];
  people: { role: Role; name: string; phone: string | null; /** How it greets them. */ greeting: string | null; texts: Record<string, string> }[];
}

/** What the sender did with one of the messages. Without a text of their own, it follows who it goes to. */
interface Draft {
  to: Role;
  text: string | null;
}

/** A client message at /jobs/AR9010/message, or a technician's at /visits/:id/message. `from` is the job or the visit on the server. */
export function MessageView({ from, back }: { from: string; back: { to: string; label: string } }) {
  const { data, waiting } = useLoad<Choices>(`${from}/messages/new`, "Couldn't open the messages.");
  if (!data) return <Page title="Message" back={back}>{waiting}</Page>;
  return <Write from={from} back={back} {...data} />;
}

function Write({ from, back, number, appliance, suggested, kinds, people }: Choices & Parameters<typeof MessageView>[0]) {
  const asked = useAddress().query.get("kind") ?? suggested;
  const kind = kinds.find((k) => k.key === asked);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  /** Who each message was opened for, since this screen was opened. */
  const [noted, setNoted] = useState<string[]>([]);
  const [failed, setFailed] = useState<{ body: object; done: string; error: string } | null>(null);

  const draft: Draft = (kind && drafts[kind.key]) || { to: kind?.to[0] ?? "atAddress", text: null };
  const person = people.find((p) => p.role === draft.to)!;
  const text = kind ? (draft.text ?? person.texts[kind.key]!) : "";
  const change = (d: Draft) => setDrafts({ ...drafts, [kind!.key]: d });
  const link = whatsAppLink(person.phone, text);
  const missing = blanks(text);
  const key = (role: Role) => `${kind?.key} ${role}`;
  const others = kind?.to.length === 2 && noted.includes(key(draft.to)) ? people.filter((p) => kind.to.includes(p.role) && !noted.includes(key(p.role))) : [];

  function switchTo(next: Choices["people"][number]) {
    const ofThis = draft.text === null ? null : greetSomebodyElse(draft.text, person.texts[kind!.key]!, person.greeting, next.greeting);
    change({ to: next.role, text: ofThis });
  }

  /** WhatsApp is open by now, so all that can go wrong is the note. */
  async function note(body: object, done: string) {
    setFailed(null);
    try {
      await api("POST", `${from}/messages`, body, {}, true);
      setNoted((n) => [...n, done]);
      say("Noted on the job");
    } catch (err) {
      setFailed({ body, done, error: explain(err, "WhatsApp was opened, but that isn't noted on the job yet.") });
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      say("Copied");
    } catch {
      say("Couldn't copy it. Select the text and copy it yourself.");
    }
  }

  return (
    <Page title="Message" sub={`${jobRef(number)}, ${applianceName(appliance)}`} back={back}>
      <div className="chips" role="group" aria-label="Which message">
        {kinds.map((k) => <button key={k.key} aria-pressed={k === kind} onClick={() => setQuery({ kind: k.key })}>{k.label}</button>)}
      </div>
      {!kind ? (
        <p className="muted">Pick a message.</p>
      ) : (
        <div className="stack form">
          <fieldset className="stack">
            <legend>To</legend>
            {people.map((p) => (
              <label key={p.role} className="checkbox">
                <input type="radio" name="to" checked={p === person} onChange={() => switchTo(p)} />
                <span>
                  {p.name}{p.phone && `, ${displayPhone(p.phone)}`} {p.phone === null ? <Pill tone="warn">No number</Pill> : !isSaPhone(p.phone) && <Pill tone="warn">Check this number</Pill>}
                  <br />
                  <span className="muted small">{people.length === 1 ? "Address and billing contact" : p.role === "atAddress" ? "At the address" : "Billing contact"}</span>
                </span>
              </label>
            ))}
          </fieldset>
          <label>
            Message
            <textarea rows={11} maxLength={MAX_MESSAGE} value={text} onChange={(e) => change({ ...draft, text: e.target.value })} />
          </label>
          <PrivateNumberNote text={text} />
          {missing.length > 0 && <p className="note">Fill in {missing.join(" and ")} first. The app doesn't know {missing.length > 1 ? "these" : "this"} yet.</p>}
          {link ? (
            <>
              {/* A real link, because a phone only goes to another app straight from a tap. */}
              <a
                className="button big-button"
                href={link}
                target="_blank"
                rel="noreferrer"
                aria-disabled={!text.trim() || undefined}
                onClick={(e) => (text.trim() ? void note({ kind: kind.key, to: draft.to, text }, key(draft.to)) : e.preventDefault())}
              >
                Open in WhatsApp
              </a>
              <p className="muted small">It opens your own WhatsApp with this text filled in, and you press send there.</p>
            </>
          ) : (
            <>
              <button className="big-button" onClick={copy}>Copy text</button>
              <p className="muted small">
                {person.phone === null ? "There is no number for them" : "WhatsApp can't open this number"}. Copy the text and send it another way. That isn't noted on the job.
              </p>
            </>
          )}
          {failed && (
            <div className="note bad">
              <ErrorText>{failed.error}</ErrorText>
              <button className="secondary" onClick={() => note(failed.body, failed.done)}>Note it again</button>
            </div>
          )}
          {noted.includes(key(draft.to)) && (
            <div className="note good" role="status">
              <p>Opened in WhatsApp for {person.name}, and noted on the job.</p>
              {others.length > 0 ? <p>This message also goes to {others[0]!.name}. <button className="link inline" onClick={() => switchTo(others[0]!)}>Write it to them</button></p> : <Link className="big-link" to={back.to}>Back to {back.label}</Link>}
            </div>
          )}
        </div>
      )}
    </Page>
  );
}

export interface OpenedMessage {
  id: string;
  label: string;
  to: string;
  phone: string;
  text: string;
  at: number;
  by: string;
}
export interface JobMessages {
  suggested: string | null;
  opened: OpenedMessage[];
}

const LINK_WORDS: Record<string, string> = {
  booked: "Tell the client the day", quote: "Quote ready message", "parts-ordered": "Parts update", "parts-delayed": "Parts update", finished: "Job finished message",
};
/** The button for the message that fits now, for the box with the next step. Nothing when none fits. */
export const SuggestedMessage = ({ job, status, suggested }: { job: string; status: string; suggested: string | null }) =>
  // The quote is only sent after the check.
  suggested === null || (status === "To check" && suggested === "quote") ? null : (
    <Link className="button secondary" to={`/jobs/${job}/message?kind=${suggested}`}>{LINK_WORDS[suggested] ?? "Message the client"}</Link>
  );
