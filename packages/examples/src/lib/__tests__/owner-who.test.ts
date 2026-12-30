import { expect, test } from "bun:test";
import { getOwnedCalendar } from "../owned-calendar-service";
import { commitHold, holdSlot } from "../bookable-service";
import { ANNA, MIN, NOW, OWNER, T, setupMeetings } from "./meeting-fixtures";

// The owner's calendar read joins the kernel's bookings (time) with booking-details (the person).

test("a booking shows its booker from booking-details; an old one with a name label reads it as legacy", async () => {
  const { dt, registry, details, state, openHolds, requests, payments, mail, now } = setupMeetings({ mode: "instant" });
  const deps = { dt, registry, details, openHolds, requests, payments, mail, now };
  const held = await holdSlot(deps, "cal1", T, T + 30 * MIN, ANNA);
  if (!held.ok) throw new Error(held.error);
  const booked = await commitHold(deps, "cal1", held.value.holdId, "Wendy Web", "wendy@example.com", ANNA);
  if (!booked.ok) throw new Error(booked.error);
  // Booked before names left the kernel: the fixture's seeded bookings carry the label "Seeded".
  state.seededBookings.push({ id: "old1", resourceId: "cal1", start: T + 60 * MIN, end: T + 90 * MIN });

  const read = await getOwnedCalendar({ dt, registry, details }, { id: "cal1", owner: OWNER });
  if (!read.ok) throw new Error(read.error);
  expect(read.value.bookings.map((b) => [b.id, b.who])).toEqual([
    [booked.value.bookingId, { name: "Wendy Web", email: "wendy@example.com", note: null, answers: [], legacy: false, guestUntold: false }],
    ["old1", { name: "Seeded", email: null, note: null, answers: [], legacy: true, guestUntold: false }],
  ]);
  // The account decides whose booking it is; the owner has no use for it and never gets it.
  expect(JSON.stringify(read.value)).not.toContain(ANNA);
});

test("a details row whose booking the kernel does not have is never shown", async () => {
  const { dt, registry, details } = setupMeetings();
  await details.put({ bookingId: "ghost", calendarId: "cal1", account: null, name: "Nobody Here", email: null, note: null, source: "web", createdAt: NOW });
  const read = await getOwnedCalendar({ dt, registry, details }, { id: "cal1", owner: OWNER });
  if (!read.ok) throw new Error(read.error);
  expect(JSON.stringify(read.value)).not.toContain("Nobody Here");
});
