import { describe, expect, test } from "bun:test";
import type { BookingSource } from "../booking-details";
import { cancelMyBooking, listMyBookings, type MyBookingsDeps } from "../my-bookings";
import { ANNA, BEN, MIN, NOW, OWNER, T, setupMeetings } from "./meeting-fixtures";

// A person sees the bookings their account made, on anyone's calendar, and can cancel those and no
// others. What still stands is read from deltat; whose it is, from booking-details.

const NOT_YOURS = { ok: false, error: "That is not one of your bookings any more." };
const TRY_AGAIN = { ok: false, error: "We could not cancel that booking. Try again in a moment." };

function setup() {
  const fixture = setupMeetings();
  const { registry, state, details, service: meetings, notices, clock, dt, payments } = fixture;
  registry.register({ id: "court", name: "Court 1", slotMinutes: 60, timezone: "UTC", owner: BEN });
  const deps: MyBookingsDeps = {
    dt,
    registry,
    details,
    meetings,
    payments,
    cancelling: fixture.cancelling,
    notify: async (n) => {
      notices.push(n);
    },
    mail: fixture.mail,
    now: () => clock.now,
  };
  /** A booking in deltat with its details row, as every way of booking leaves one. */
  const booked = async (id: string, account: string | null, opts: { calendarId?: string; start?: number; source?: BookingSource } = {}) => {
    const calendarId = opts.calendarId ?? "court";
    const start = opts.start ?? T;
    state.seededBookings.push({ id, resourceId: calendarId, start, end: start + 60 * MIN });
    await details.put({ bookingId: id, calendarId, account, name: "Anna", email: null, note: null, source: opts.source ?? "web", createdAt: NOW });
  };
  const ids = async (account: string) => {
    const list = await listMyBookings(deps, account);
    if (!list.ok) throw new Error(list.error);
    return list.value.map((b) => b.id);
  };
  return { ...fixture, deps, booked, ids };
}

describe("seeing your bookings", () => {
  test("only your own, on every calendar, soonest first", async () => {
    const { booked, ids } = setup();
    await booked("later", ANNA, { start: T + 120 * MIN });
    await booked("sooner", ANNA, { calendarId: "cal1" });
    await booked("bens", BEN);
    await booked("visitors", null);
    expect(await ids(ANNA)).toEqual(["sooner", "later"]);
    expect(await ids(BEN)).toEqual(["bens"]);
  });

  test("each says where and when, and no account appears anywhere in it", async () => {
    const { booked, deps } = setup();
    await booked("b", ANNA);
    const list = await listMyBookings(deps, ANNA);
    expect(list).toEqual({
      ok: true,
      value: [
        {
          ...{ id: "b", calendarId: "court", calendarName: "Court 1", timezone: "UTC", start: T, end: T + 60 * MIN, started: false, source: "web", paid: null, example: false },
          ...{ cancel: { kind: "always" }, canCancel: true, answers: [] },
        },
      ],
    });
    expect(JSON.stringify(list)).not.toContain("issuer.test");
  });

  test("one that is running still shows, and one that has ended does not", async () => {
    const { booked, ids, deps, clock } = setup();
    await booked("b", ANNA);
    clock.now = T + 59 * MIN;
    expect(await listMyBookings(deps, ANNA)).toMatchObject({ ok: true, value: [{ id: "b", started: true }] });
    clock.now = T + 60 * MIN;
    expect(await ids(ANNA)).toEqual([]);
  });

  test("one the owner cancelled is gone, even while its details row is still stored", async () => {
    const { booked, ids, state, details } = setup();
    await booked("b", ANNA);
    state.cancelled.push("b");
    expect(await details.get("b")).toBeDefined();
    expect(await ids(ANNA)).toEqual([]);
  });

  test("an outage says so, instead of showing an empty list", async () => {
    const { booked, deps, state } = setup();
    await booked("b", ANNA);
    state.readsFail = true;
    expect(await listMyBookings(deps, ANNA)).toEqual({ ok: false, error: "Your bookings could not be loaded." });
  });
});

describe("cancelling a booking", () => {
  test("takes it out of deltat, forgets the details, and tells the calendar's owner", async () => {
    const { booked, ids, deps, state, details, notices } = setup();
    await booked("b", ANNA);
    expect(await cancelMyBooking(deps, ANNA, "b")).toEqual({ ok: true, value: null });
    expect(state.cancelled).toEqual(["b"]);
    expect(await details.get("b")).toBeUndefined();
    expect(await ids(ANNA)).toEqual([]);
    expect(notices).toEqual([
      { kind: "booking_cancelled", calendarId: "court", bookingId: "b", text: '"Anna" cancelled Sun 6 Jan, 10:00 to 11:00 (UTC) on Court 1' },
    ]);
  });

  test("someone else's, a visitor's and an unknown booking all get the same answer, and stay", async () => {
    const { booked, deps, state, notices } = setup();
    await booked("bens", BEN);
    await booked("visitors", null);
    for (const id of ["bens", "visitors", "no-such-booking", ""]) {
      expect(await cancelMyBooking(deps, ANNA, id)).toEqual(NOT_YOURS);
    }
    expect(state.cancelled).toEqual([]);
    expect(notices).toEqual([]);
  });

  test("owning the calendar does not make its bookings yours here", async () => {
    const { booked, deps, state } = setup();
    await booked("b", ANNA, { calendarId: "cal1" });
    expect(await cancelMyBooking(deps, OWNER, "b")).toEqual(NOT_YOURS);
    expect(state.cancelled).toEqual([]);
  });

  test("is refused from the moment it starts", async () => {
    const { booked, deps, state, clock } = setup();
    await booked("b", ANNA);
    clock.now = T;
    expect(await cancelMyBooking(deps, ANNA, "b")).toMatchObject({ ok: false, error: expect.stringContaining("already started") });
    expect(state.cancelled).toEqual([]);
    clock.now = T - 1;
    expect((await cancelMyBooking(deps, ANNA, "b")).ok).toBe(true);
  });

  test("two cancels at once tell the owner once", async () => {
    const { booked, deps, notices } = setup();
    await booked("b", ANNA);
    await Promise.all([cancelMyBooking(deps, ANNA, "b"), cancelMyBooking(deps, ANNA, "b")]);
    expect(notices).toHaveLength(1);
  });

  test("a second cancel that comes when the booking is just gone does not keep the owner from being told", async () => {
    const { booked, deps, details, notices } = setup();
    await booked("b", ANNA);
    const interrupted: MyBookingsDeps["cancelling"] = {
      cancel: async (bookings) => {
        const gone = await deps.cancelling.cancel(bookings);
        expect(await cancelMyBooking(deps, ANNA, "b")).toEqual({ ok: true, value: null });
        return gone;
      },
    };
    expect(await cancelMyBooking({ ...deps, cancelling: interrupted }, ANNA, "b")).toEqual({ ok: true, value: null });
    expect(notices.map((n) => n.kind)).toEqual(["booking_cancelled"]);
    expect(await details.get("b")).toBeUndefined();
  });

  test("a lost reply is not reported as a failure when the cancel went through", async () => {
    const { booked, deps, state, notices } = setup();
    await booked("b", ANNA);
    state.cancelFails = "reply_lost";
    expect(await cancelMyBooking(deps, ANNA, "b")).toEqual({ ok: true, value: null });
    expect(notices).toHaveLength(1);
  });

  test("a cancel that never arrived says so, keeps the booking, and works the next time", async () => {
    const { booked, ids, deps, state, notices } = setup();
    await booked("b", ANNA);
    state.cancelFails = "not_sent";
    expect(await cancelMyBooking(deps, ANNA, "b")).toEqual(TRY_AGAIN);
    expect(await ids(ANNA)).toEqual(["b"]);
    expect(notices).toEqual([]);
    state.cancelFails = null;
    expect((await cancelMyBooking(deps, ANNA, "b")).ok).toBe(true);
  });

  test("during an outage nothing is cancelled and nothing is forgotten", async () => {
    const { booked, deps, state, details } = setup();
    await booked("b", ANNA);
    state.readsFail = true;
    expect(await cancelMyBooking(deps, ANNA, "b")).toEqual(TRY_AGAIN);
    expect(state.cancelled).toEqual([]);
    expect(await details.get("b")).toBeDefined();
  });

  test("an owner who cannot be told does not stop the cancel", async () => {
    const { booked, deps, state } = setup();
    await booked("b", ANNA);
    const unreachable = async () => {
      throw new Error("down");
    };
    expect(await cancelMyBooking({ ...deps, notify: unreachable }, ANNA, "b")).toEqual({ ok: true, value: null });
    expect(state.cancelled).toEqual(["b"]);
  });

  test("an approved meeting request stops reading as booked", async () => {
    const { ask, service, store, deps } = setup();
    const asked = await ask();
    if (!asked.ok) throw new Error(asked.error);
    const approved = await service.approve({ requestId: asked.value.id, owner: OWNER });
    if (!approved.ok || approved.value.decision.status !== "approved") throw new Error("not approved");
    expect(await cancelMyBooking(deps, ANNA, approved.value.decision.bookingId)).toEqual({ ok: true, value: null });
    expect(store.get(asked.value.id)?.decision.status).toBe("cancelled");
    // Final: the owner cannot approve it a second time.
    expect(await service.approve({ requestId: asked.value.id, owner: OWNER })).toEqual({ ok: false, error: "That request is already cancelled." });
  });
});
