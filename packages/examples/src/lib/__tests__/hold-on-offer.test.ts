import { expect, test } from "bun:test";
import { holdSlot } from "../bookable-service";
import { ANNA, MIN, OWNER, T, setupMeetings } from "./meeting-fixtures";

// A time that is not on offer is refused on a calendar without a plan too. The live side, with what the
// booking page and the agent's tool really show, is in integration/places.integration.test.ts.

const HOUR = 60 * MIN;
const NOT_OFFERED = { ok: false, error: "That is not one of the times offered here. Pick one from the list." };

/** Open from 10 to 14 by the clock in Berlin, an hour each. T is 11:00 there. */
function setup() {
  const f = setupMeetings({ mode: "instant" });
  const week = Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, [{ start: "10:00", end: "14:00" }]]));
  f.registry.updateOwned("cal1", OWNER, { week, slotMinutes: 60 });
  const hold = (start: number, end = start + HOUR) => holdSlot(f, "cal1", start, end, ANNA);
  return { ...f, week, hold };
}

test.each([
  ["seven minutes past", T + 7 * MIN, T + 67 * MIN],
  ["two at once", T, T + 2 * HOUR],
  ["half of one", T, T + 30 * MIN],
  ["after closing", T + 3 * HOUR, T + 4 * HOUR],
  ["over already", T - 20 * 365 * 24 * HOUR, T - 20 * 365 * 24 * HOUR + HOUR],
])("%s: refused before anything is held", async (_, start, end) => {
  const { hold, state } = setup();
  expect(await hold(start, end)).toEqual(NOT_OFFERED);
  expect(state.placed).toEqual([]);
});

test("what is offered is held, with turnover counted in", async () => {
  const { hold, state } = setup();
  expect((await hold(T)).ok).toBe(true);
  state.resources.set("cal1", { id: "cal1", parentId: null, name: null, capacity: 1, bufferAfter: 15 * MIN });
  expect(await hold(T)).toEqual(NOT_OFFERED);
  expect((await hold(T + 15 * MIN)).ok).toBe(true);
});

test("a calendar from before the weekly hours were kept is counted from its open time", async () => {
  const { hold, registry, state } = setup();
  registry.updateOwned("cal1", OWNER, { week: {} });
  state.free = [{ start: T + 20 * MIN, end: T + 5 * HOUR }];
  expect((await hold(T + 80 * MIN)).ok).toBe(true);
  expect(await hold(T + HOUR)).toEqual(NOT_OFFERED);
});
