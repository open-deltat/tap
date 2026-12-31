import { expect, test } from "bun:test";
import { checkFloorPlan } from "@open-deltat/examples/lib/floor-plan";
import { inputOf, itemsOf } from "./draft";
import { placesDraft, startsFor } from "./starts";

test("every start with something on it can be saved as it is", () => {
  const drawn = startsFor(12).filter(({ draft }) => draft.things.length > 0);
  expect(drawn.map(({ label, draft }) => [label, checkFloorPlan(inputOf(draft, 0)).ok])).toEqual(
    ["12 places", "a restaurant", "a cinema", "an office", "a car park"].map((what) => [`Start with ${what}`, true])
  );
});

test("a calendar that takes one booking at a time is not offered a plan of its places", () => {
  expect(startsFor(1).some(({ label }) => label.includes("places"))).toBe(false);
});

test("as many places as there are now, up to as many as a plan can have", () => {
  for (const count of [2, 7, 48, 300]) {
    const draft = placesDraft(count);
    expect(itemsOf(draft)).toHaveLength(count);
    expect(checkFloorPlan(inputOf(draft, 0)).ok).toBe(true);
  }
  expect(itemsOf(placesDraft(500))).toHaveLength(300);
});
