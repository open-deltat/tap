import { describe, expect, test } from "bun:test";
import { cancelOwnedBooking } from "../owned-calendar-service";
import { ANNA, BEN, MIN, NOW, OWNER, T, annaContact, setupMeetings } from "./meeting-fixtures";

// The owner takes back a booking on their own calendar, and whoever asked for that meeting can see it.

function setup() {
  const fixture = setupMeetings();
  const { dt, registry, details, payments, cancelling, mail, service: meetings, state } = fixture;
  const deps = { dt, registry, details, payments, cancelling, meetings, mail, now: () => NOW };
  const cancel = (bookingId: string, owner = OWNER) => cancelOwnedBooking(deps, { id: "cal1", owner, bookingId });
  /** A meeting Anna asked for and the owner approved. */
  const approved = async () => {
    const asked = await meetings.request({ calendarId: "cal1", requester: ANNA, contact: annaContact, start: T, end: T + 30 * MIN });
    if (!asked.ok) throw new Error(asked.error);
    const answer = await meetings.approve({ requestId: asked.value.id, owner: OWNER });
    if (!answer.ok || answer.value.decision.status !== "approved") throw new Error("not approved");
    const { bookingId } = answer.value.decision;
    state.seededBookings.push({ id: bookingId, resourceId: "cal1", start: T, end: T + 30 * MIN });
    return bookingId;
  };
  const status = () => meetings.mine(ANNA)[0]?.decision.status;
  return { ...fixture, cancel, approved, status };
}

describe("the owner cancels a meeting they approved", () => {
  test("the request no longer reads as booked, for the person who asked and in the owner's inbox", async () => {
    const { approved, cancel, status, details, state } = setup();
    const bookingId = await approved();
    expect(status()).toBe("approved");
    expect(await cancel(bookingId)).toMatchObject({ ok: true });
    expect(state.cancelled).toEqual([bookingId]);
    expect(status()).toBe("cancelled");
    expect(await details.get(bookingId)).toBeUndefined();
  });

  test("when the answer is lost but the booking is gone, it counts as cancelled", async () => {
    const { approved, cancel, status, state } = setup();
    const bookingId = await approved();
    state.cancelFails = "reply_lost";
    expect(await cancel(bookingId)).toMatchObject({ ok: true });
    expect(status()).toBe("cancelled");
  });

  test("when it did not happen, nothing says it did", async () => {
    const { approved, cancel, status, details, state } = setup();
    const bookingId = await approved();
    state.cancelFails = "not_sent";
    expect(await cancel(bookingId)).toEqual({ ok: false, error: "That booking could not be cancelled. Try again in a moment." });
    expect(status()).toBe("approved");
    expect(await details.get(bookingId)).toBeDefined();
  });

  test("nobody but the owner can", async () => {
    const { approved, cancel, status, state } = setup();
    const bookingId = await approved();
    expect(await cancel(bookingId, BEN)).toEqual({ ok: false, error: "You do not own this calendar." });
    expect(state.cancelled).toEqual([]);
    expect(status()).toBe("approved");
  });
});
