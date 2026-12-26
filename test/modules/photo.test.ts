import { expect, it } from "vitest";
import { arrange, photoName } from "../../src/domain/photo";

const p = (id: string, kind: "plate" | "release" | "fault" | "appliance" | null) => ({ id, kind });
const photos = [p("6", "plate"), p("5", null), p("4", "release"), p("3", "fault"), p("2", "plate"), p("1", "appliance")];
const ids = (list: { id: string }[]) => list.map((x) => x.id).join("");

it.each([
  [true, [["plate", "62"], ["release", "4"]], "531"],
  // Without the rule there is no slot, and a release form that is there anyway still shows.
  [false, [["plate", "62"]], "5431"],
])("puts each photo in its place, with a release form slot: %s", (release, slots, others) => {
  const got = arrange(photos, release);
  expect(got.slots.map((s) => [s.kind, ids(s.photos)])).toEqual(slots);
  expect(ids(got.others)).toBe(others);
});

it("has a name for a photo that nobody has labelled", () => {
  expect([photoName(null), photoName("plate")]).toEqual(["Photo", "Rating plate"]);
});
