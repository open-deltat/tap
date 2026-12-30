import { expect, test } from "bun:test";
import { holdSlot } from "../bookable-service";
import type { BookingDetails, BookingDetailsStore } from "../booking-details";
import { ANNA, MIN, OWNER, T, setupMeetings } from "./meeting-fixtures";
import { GUEST, setupPasses } from "./pass-fixtures";

// An entry of an old calendar waits for a time that deltat shows as free. However that came about, none
// of the ways to book gets it. What becomes of the entry is in import.integration.test.ts.

const waits: BookingDetails = {
  ...{ bookingId: "old", calendarId: "cal1", account: null, name: "Vera", email: "vera@example.com", note: null, source: "import", createdAt: 0 },
  oldEntry: { label: "ref_old", start: T, end: T + 60 * MIN, wholeDay: false, places: 1, lacks: [{ start: T, end: T + 30 * MIN }] },
};

test("not by the booking page, which can book right after it", async () => {
  const f = setupMeetings({ mode: "instant" });
  await f.details.put(waits);
  // Given back each time, or the third would be refused for being one too many.
  for (let i = 0; i < 3; i += 1) expect((await holdSlot(f, "cal1", T, T + 30 * MIN, ANNA)).ok).toBe(false);
  expect((await holdSlot(f, "cal1", T + 30 * MIN, T + 60 * MIN, ANNA)).ok).toBe(true);
});

test("not by a meeting its owner approves", async () => {
  const f = setupMeetings();
  await f.details.put(waits);
  const asked = await f.ask();
  if (!asked.ok) throw new Error(asked.error);
  expect((await f.service.approve({ requestId: asked.value.id, owner: OWNER })).ok).toBe(false);
  expect(f.state.bookings).toEqual([]);
});

test("not with a booking pass", async () => {
  const f = setupPasses();
  await f.details.put(waits);
  expect((await f.passes.hold({ token: f.mint().token, caller: GUEST, start: T })).ok).toBe(false);
});

test("the store keeps it until it is over, and forgets the person when asked to, but not the time", async () => {
  const f = setupMeetings();
  await f.details.put(waits);
  const nothingBooked: Parameters<BookingDetailsStore["sweep"]>[0] = async () => new Set();
  expect(await f.details.sweep(nothingBooked)).toBe(0);
  expect(await f.details.erase({ email: "VERA@example.com" })).toBe(1);
  expect(await f.details.oldEntries()).toEqual([{ ...waits, name: "Text deleted", email: null }]);
  f.clock.now = T + 120 * MIN + 1;
  expect(await f.details.sweep(nothingBooked)).toBe(1);
});
