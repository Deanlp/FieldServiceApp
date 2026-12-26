import { describe, expect, it, vi } from "vitest";
import { askAbout, checkAnswer } from "../../src/domain/job-note";
import { privateNumberIn } from "../../src/domain/private-number";
import { MESSAGES, SAMPLE_LISTS } from "../../src/domain/sample-messages";
import { askWorkersAi, READER_MODELS, workersAiReader } from "../../src/worker/adapters/workers-ai";

const { text, answer } = MESSAGES[0]!;
const question = askAbout(text, SAMPLE_LISTS);
/** A stand-in for Cloudflare: it gives one reply, or fails, and keeps what it was asked. */
function cloudflare(reply: unknown) {
  const run = vi.fn(async (_model: string, _inputs: Record<string, any>, _options: Record<string, any>) => {
    if (reply instanceof Error) throw reply;
    return reply;
  });
  return { run, ai: { run } as unknown as Pick<Ai, "run"> };
}
const chat = (content: unknown) => ({ choices: [{ message: { content } }], usage: { prompt_tokens: 900, completion_tokens: 120 } });

describe("asking Workers AI", () => {
  it.each(READER_MODELS)("%s gets the message by itself, the lists, a fixed form and a time limit", async (model) => {
    const { run, ai } = cloudflare(chat(JSON.stringify(answer)));
    expect(await askWorkersAi(ai, model, question)).toEqual({ answer, tokens: { in: 900, out: 120 } });
    const [asked, inputs, options] = run.mock.calls[0]!;
    expect(asked).toBe(model);
    expect(inputs.messages.map((m: { role: string }) => m.role)).toEqual(["system", "user"]);
    expect(inputs.messages[1].content).toBe(text);
    expect(inputs.messages[0].content).not.toContain("Thabo");
    expect(inputs.messages[0].content).toContain("Tumble dryer");
    expect(inputs.response_format?.json_schema.schema ?? inputs.guided_json).toBe(question.schema);
    expect(inputs.max_tokens ?? inputs.max_completion_tokens).toBeLessThanOrEqual(2000);
    expect(options.signal).toBeInstanceOf(AbortSignal);
    expect(options).not.toHaveProperty("gateway"); // one could keep what is sent
  });

  it.each([
    ["the older form of a reply", { response: JSON.stringify(answer) }],
    ["an object instead of text", { response: answer }],
    ["a code block around it", chat("Here you are:\n```json\n" + JSON.stringify(answer) + "\n```")],
  ])("reads %s", async (_what, reply) => {
    expect((await askWorkersAi(cloudflare(reply).ai, READER_MODELS[0]!, question)).answer).toEqual(answer);
  });

  it.each([["words", chat("I can't help with that")], ["half an answer", chat('{"name": "Tha')], ["nothing", chat(null)], ["an empty reply", undefined]])("%s counts as no answer", async (_what, reply) => {
    const got = await workersAiReader(cloudflare(reply).ai, READER_MODELS[0]!).read(question);
    expect(checkAnswer(got, text, SAMPLE_LISTS)).toBeNull();
  });

  it("says nothing of the message when it fails", async () => {
    const reader = workersAiReader(cloudflare(new Error(`3040: busy with ${text}`)).ai, READER_MODELS[0]!);
    const err = (await reader.read(question).catch((e: unknown) => e)) as Error;
    expect(err.message).toBe("The AI service didn't answer.");
    expect(String(err.cause ?? "") + err.stack).not.toContain("Thabo");
  });

  it("isn't ready with a model it doesn't know", () => {
    expect(workersAiReader(cloudflare(null).ai, "@cf/made-up/model").ready).toBe(false);
    expect(workersAiReader(cloudflare(null).ai, READER_MODELS[0]!).ready).toBe(true);
  });
});

describe("the made-up messages", () => {
  it.each(MESSAGES)("$name: nothing in it that the app refuses, and its right answer passes the check in full", ({ text, answer }) => {
    expect(privateNumberIn(text)).toBeNull();
    const checked = Object.values(checkAnswer(answer, text, SAMPLE_LISTS)!).filter((v) => v !== null);
    expect(checked).toHaveLength(Object.keys(answer).length);
  });
});
