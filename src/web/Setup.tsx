import { useEffect, useState, type FormEvent } from "react";
import { api, ApiError } from "./api";

const ERRORS: Record<string, string> = {
  forbidden: "That setup key isn't right. It has to match SETUP_TOKEN on the Worker in Cloudflare.",
  setup_key_too_short: "The setup key in Cloudflare is too short. Make SETUP_TOKEN at least 20 letters and numbers, then use the new one here.",
  already_set_up: "The first login has already been made and used. Go to the sign-in page.",
  name_and_email_required: "Enter your name and your email address.",
  too_many_tries: "Too many tries from this connection. Wait an hour, then try again.",
};

/** Makes the first login, once, at /setup. After that the owner adds everyone else under Users. */
export function Setup({ onDone }: { onDone: (email: string) => void }) {
  const [open, setOpen] = useState<boolean | null>(null);
  useEffect(() => {
    api<{ open: boolean }>("GET", "/setup").then((s) => setOpen(s.open), () => setOpen(true)); // unsure: the server decides
  }, []);
  const [key, setKey] = useState("");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { code } = await api<{ code: "sent" | "refused" | "email_not_set_up" }>("POST", "/setup", { name, email }, { "x-setup-token": key.trim() });
      if (code === "sent") return onDone(email.trim());
      setError(
        code === "refused"
          ? "Your setup key is right, but the email service refused to send your code. Check RESEND_API_KEY and MAIL_FROM in Cloudflare. While you use Resend's test sender, it only mails the address of your own Resend account. Then press the button again."
          : "Your setup key is right, but the app can't send email yet. Add RESEND_API_KEY and MAIL_FROM to the Worker in Cloudflare, then press the button again.",
      );
    } catch (err) {
      setError((err instanceof ApiError && ERRORS[err.code]) || "Couldn't make the login. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  if (open === null) return <main className="shell"><p className="muted">Loading…</p></main>;
  if (!open)
    return (
      <main className="shell narrow stack">
        <h1>Happy Home Field Service</h1>
        <p>{ERRORS.already_set_up}</p>
        <a href="/">Go to the sign-in page</a>
      </main>
    );
  return (
    <main className="shell narrow">
      <h1>Happy Home Field Service</h1>
      <form onSubmit={submit} className="stack">
        <h2>Make the first login</h2>
        <p className="muted">This is for the owner, once. You add everyone else after you sign in.</p>
        <label>
          Setup key
          {/* Not a password box: the phone would offer to save the key. */}
          <input className="covered" type="text" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} required value={key} onChange={(e) => setKey(e.target.value)} />
        </label>
        <label>
          Your name
          <input autoComplete="name" required value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          Your email
          <input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        <button disabled={busy}>{busy ? "Making the login…" : "Make my login and email me a code"}</button>
        {/* A plain link: the page loads again at the sign-in screen. */}
        <a href="/">Go to the sign-in page</a>
      </form>
    </main>
  );
}
