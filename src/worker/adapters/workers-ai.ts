import type { NoteQuestion } from "../../domain/job-note";
import { ReaderError, type JobReader, type ReaderAnswer } from ".";

/**
 * Cloudflare Workers AI, which reads a pasted message for a new Job (ADR 0023). It is part of the app's own Cloudflare account, so there is
 * no key. Never set a gateway here: that can keep what is sent.
 */

/** Long enough for a slow answer, and short enough for somebody who waits for it. */
const TIME_LIMIT_MS = 25_000;

type Options = (question: NoteQuestion) => Record<string, unknown>;
const inJson = (question: NoteQuestion) => ({ response_format: { type: "json_schema", json_schema: { name: "job", schema: question.schema, strict: true } } });
/** Each model asks for the fixed form in its own way, and thinks as little as it can. */
const MODELS: Record<string, Options> = {
  "@cf/google/gemma-4-26b-a4b-it": (q) => ({ ...inJson(q), max_completion_tokens: 1000, chat_template_kwargs: { enable_thinking: false } }),
  "@cf/openai/gpt-oss-120b": (q) => ({ ...inJson(q), max_tokens: 2000, reasoning_effort: "low" }),
  "@cf/mistralai/mistral-small-3.1-24b-instruct": (q) => ({ guided_json: q.schema, max_tokens: 1000 }),
};
export const READER_MODELS = Object.keys(MODELS);

/** Asks one model one question. What it throws can hold words of the question, so never log or show that. */
export async function askWorkersAi(ai: Pick<Ai, "run">, model: string, question: NoteQuestion): Promise<ReaderAnswer> {
  const messages = [
    // The form goes in the words as well, because a model isn't certain to keep to the schema.
    { role: "system", content: `${question.instructions}\n\nAnswer with one JSON object and nothing else. It follows this JSON schema:\n${JSON.stringify(question.schema)}` },
    { role: "user", content: question.text },
  ];
  const run = ai.run.bind(ai) as (model: string, inputs: Record<string, unknown>, options: AiOptions) => Promise<unknown>;
  const reply = await run(model, { messages, temperature: 0, ...MODELS[model]!(question) }, { signal: AbortSignal.timeout(TIME_LIMIT_MS) });
  const r = (reply ?? {}) as { choices?: { message?: { content?: unknown } }[]; response?: unknown; usage?: { prompt_tokens?: number; completion_tokens?: number } };
  return {
    answer: readJson(r.choices?.[0]?.message?.content ?? r.response),
    tokens: { in: r.usage?.prompt_tokens ?? 0, out: r.usage?.completion_tokens ?? 0 },
  };
}

/** The object in an answer, also when the model put words or a code block around it. Without one, the answer as it is. */
function readJson(answer: unknown): unknown {
  if (typeof answer !== "string") return answer;
  try {
    return JSON.parse(answer.slice(answer.indexOf("{"), answer.lastIndexOf("}") + 1));
  } catch {
    return answer;
  }
}

export function workersAiReader(ai: Pick<Ai, "run">, model: string): JobReader {
  return {
    ready: model in MODELS,
    async read(question) {
      try {
        return (await askWorkersAi(ai, model, question)).answer;
      } catch {
        throw new ReaderError("The AI service didn't answer.", true);
      }
    },
  };
}
