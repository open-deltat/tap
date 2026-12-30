import { expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { openCancelling, type CancellingDeps } from "../cancelling";
import { MIN, T, fakeDeltaT, tmpPath } from "./meeting-fixtures";

// Three tables booked in one go, cancelled by a site that can die after any of them.

/** No entries of an old calendar. The suite against a real deltat has those (import.integration.test.ts). */
const nothingOld: Omit<CancellingDeps, "dt"> = { details: { erase: async () => 0 }, stillTaken: { after: (_ids, work) => work() } };

function setup() {
  const { dt, state } = fakeDeltaT();
  const path = tmpPath(`cancelling_${crypto.randomUUID()}`);
  const clock = { now: T - 60 * MIN };
  const three = ["a", "b", "c"].map((id) => ({ id, resourceId: `table-${id}`, start: T, end: T + 60 * MIN }));
  state.seededBookings.push(...three);
  /** The site that opens this file; `answers` is how many cancels deltat still takes from it. */
  const site = (answers = Infinity) => {
    const left = { answers };
    const cancel = async (id: string) => {
      if (left.answers === 0) throw new Error("read ECONNRESET");
      left.answers -= 1;
      await dt.bookings.cancel(id);
    };
    const get: typeof dt.bookings.get = async (...args) => {
      if (left.answers === 0) throw new Error("read ECONNRESET");
      return dt.bookings.get(...args);
    };
    return openCancelling(path, { ...nothingOld, dt: { bookings: { ...dt.bookings, cancel, get } } as typeof dt, now: () => clock.now });
  };
  const standing = () => three.filter((b) => !state.cancelled.includes(b.id)).map((b) => b.id);
  return { site, three, standing, clock, state, path, written: (): unknown => JSON.parse(readFileSync(path, "utf-8")) };
}

test.each([0, 1, 2])("the site dies after %i of three: the next start cancels the rest", async (after) => {
  const { site, three, standing, written } = setup();
  expect(await site(after).cancel(three)).toBe(true);
  expect(standing()).toHaveLength(3 - after);
  await site().finish();
  expect(standing()).toEqual([]);
  expect(written()).toEqual([]);
});

test("one that went through leaves nothing to finish", async () => {
  const { site, three, standing, written } = setup();
  expect(await site().cancel(three)).toBe(true);
  expect(standing()).toEqual([]);
  expect(written()).toEqual([]);
});

test("a booking by itself is cancelled or it is not, and the answer says which", async () => {
  const { site, three, standing } = setup();
  expect(await site(0).cancel(three.slice(0, 1))).toBe(false);
  await site().finish();
  expect(standing()).toEqual(["a", "b", "c"]);
  expect(await site().cancel(three.slice(0, 1))).toBe(true);
  expect(standing()).toEqual(["b", "c"]);
});

test("what cannot be written down is not begun", async () => {
  const { three, standing, state } = setup();
  const complained = spyOn(console, "error").mockImplementation(() => {});
  // A folder where the file should be.
  const cancelling = openCancelling("/dev/null/cancelling.json", { ...nothingOld, dt: fakeDeltaT().dt });
  expect(await cancelling.cancel(three)).toBe(false);
  expect(complained).toHaveBeenCalledTimes(1);
  complained.mockRestore();
  expect(state.cancelled).toEqual([]);
  expect(standing()).toHaveLength(3);
});

test("it stops trying once the time is over", async () => {
  const { site, three, clock, written } = setup();
  await site(1).cancel(three);
  clock.now = T + 60 * MIN;
  await site(0).finish();
  expect(written()).toEqual([]);
});
