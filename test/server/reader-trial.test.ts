import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { NoteQuestion } from "../../src/domain/job-note";
import { MESSAGES } from "../../src/domain/sample-messages";
import { TRIAL } from "../../src/worker/reader-trial";
import { EVERY_15_MINUTES, NIGHTLY } from "../../src/worker/scheduled";
import { harness } from "../support/auth";

function setup(ask: (model: string, q: NoteQuestion) => unknown) {
  const h = harness();
  const asked: { model: string; question: NoteQuestion }[] = [];
  h.deps.readerTrial = {
    models: ["one", "two"],
    ask: async (model, question) => {
      asked.push({ model, question });
      return { answer: ask(model, question), tokens: { in: 900, out: 100 } };
    },
  };
  const rows = async () => (await env.DB.prepare("SELECT * FROM reader_trial ORDER BY model, tried_at").all<Record<string, unknown>>()).results;
  return { h, asked, rows };
}

describe("trying the AI service on made-up messages", () => {
  it("asks each model for each message once, and keeps the answers", async () => {
    const { h, asked, rows } = setup(() => ({ name: "Thabo Fictional" }));
    await h.scheduled(NIGHTLY);
    expect(asked).toEqual([]);
    await h.scheduled(EVERY_15_MINUTES);
    await h.scheduled(EVERY_15_MINUTES);
    expect(asked).toHaveLength(2 * MESSAGES.length);
    expect(new Set(asked.map((a) => a.question.text))).toEqual(new Set(MESSAGES.map((m) => m.text)));
    const all = await rows();
    expect(all).toHaveLength(2 * MESSAGES.length);
    expect(all[0]).toMatchObject({ trial: TRIAL, model: "one", message: MESSAGES[0]!.name, answer: '{"name":"Thabo Fictional"}', problem: null, tokens_in: 900, tokens_out: 100, tries: 1 });
  });

  it("asks a model that fails once more, and then leaves it", async () => {
    const { h, asked, rows } = setup((model) => {
      if (model === "two") throw new Error("3040: out of capacity");
      return "no JSON";
    });
    for (let i = 0; i < 4; i++) await h.scheduled(EVERY_15_MINUTES);
    expect(asked.filter((a) => a.model === "one")).toHaveLength(MESSAGES.length);
    expect(asked.filter((a) => a.model === "two")).toHaveLength(2 * MESSAGES.length);
    expect((await rows()).at(-1)).toMatchObject({ model: "two", answer: null, problem: "Error: 3040: out of capacity", tries: 2 });
  });

  it("sends nothing of the business", async () => {
    const { h, asked } = setup(() => null);
    const owner = await h.setupOwner();
    await h.call("POST", "/api/settings/partners", { name: "Partner Nobody Should See" }, owner);
    await h.scheduled(EVERY_15_MINUTES);
    expect(asked.length).toBeGreaterThan(0);
    expect(JSON.stringify(asked)).not.toContain("Nobody Should See");
  });

  it("doesn't switch the part on", async () => {
    const { h } = setup(() => null);
    const owner = await h.setupOwner();
    await h.scheduled(EVERY_15_MINUTES);
    expect((await h.call("GET", "/api/job-reader", undefined, owner)).body).toEqual({ on: false });
  });
});
