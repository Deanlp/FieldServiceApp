import type { Mailer } from "./index";

/** Its name goes in the log, so it says why without the address: 401 or 403 is the key, 422 the sender. */
class EmailRefused extends Error {
  constructor(status: number) {
    super("Resend refused the email");
    this.name = `EmailRefused ${status}`;
  }
}

/** Sends through Resend (docs/research/email-provider.md). */
export function resendMailer(apiKey: string, from: string): Mailer {
  return {
    ready: true,
    async send(email) {
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({ from, to: email.to, subject: email.subject, text: email.text }),
      });
      if (!res.ok) throw new EmailRefused(res.status);
    },
  };
}

/** Local development only: prints the email to the Wrangler console instead of sending it. */
export function consoleMailer(): Mailer {
  return {
    ready: true,
    async send(email) {
      console.log(`[dev mail] to=${email.to.join(",")} subject=${email.subject}\n${email.text}`);
    },
  };
}
