import { askAbout } from "../domain/job-note";
import { MESSAGES, SAMPLE_LISTS } from "../domain/sample-messages";
import type { NoteQuestion } from "../domain/job-note";
import type { ReaderAnswer } from "./adapters";

/** Go one up to ask everything again, after a change to the question, a made-up message or how a model is asked. */
export const TRIAL = 2;
/** A model that was busy is asked once more. More would only cost more. */
const MAX_TRIES = 2;

/** The models to try, and how to ask one. */
export interface ReaderTrial {
  models: string[];
  ask(model: string, question: NoteQuestion): Promise<ReaderAnswer>;
}

/**
 * Tries the AI service on the made-up messages (#81), on schedule: it only exists at Cloudflare, so no test can. Each model reads each
 * message once, and the answers stay in `reader_trial` for somebody to compare. Nothing of the business is asked or kept: it uses the
 * messages and lists in src/domain/sample-messages.ts.
 */
export async function runReaderTrial(db: D1Database, trial: ReaderTrial, now: () => number): Promise<void> {
  const { results } = await db.prepare("SELECT model, message, answer IS NOT NULL AS answered, tries FROM reader_trial WHERE trial = ?").bind(TRIAL).all<{ model: string; message: string; answered: number; tries: number }>();
  const done = new Set(results.filter((r) => r.answered || r.tries >= MAX_TRIES).map((r) => `${r.model} ${r.message}`));
  for (const model of trial.models) {
    for (const { name, text } of MESSAGES) {
      if (done.has(`${model} ${name}`)) continue;
      const start = now();
      // Counted before it is asked, so that a run that is cut off can't ask for ever.
      await db.prepare("INSERT INTO reader_trial (trial, model, message, tries, tried_at) VALUES (?, ?, ?, 1, ?) ON CONFLICT (trial, model, message) DO UPDATE SET tries = tries + 1, tried_at = excluded.tried_at").bind(TRIAL, model, name, start).run();
      let got: ReaderAnswer | null = null;
      let problem: string | null = null;
      try {
        got = await trial.ask(model, askAbout(text, SAMPLE_LISTS));
      } catch (err) {
        problem = String(err).slice(0, 500); // safe to keep here, because the message is made up
      }
      await db.prepare("UPDATE reader_trial SET answer = ?, problem = ?, tokens_in = ?, tokens_out = ?, took_ms = ? WHERE trial = ? AND model = ? AND message = ?")
        .bind(got ? (JSON.stringify(got.answer) ?? "null").slice(0, 5000) : null, problem, got?.tokens.in ?? 0, got?.tokens.out ?? 0, now() - start, TRIAL, model, name)
        .run();
    }
  }
}
