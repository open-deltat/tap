import { describe, expect, test } from "bun:test";
import { commitHold, holdSlot, type HoldDeps } from "../bookable-service";
import { isOpaqueRef, type BookingDetailsStore } from "../booking-details";
import { ANNA, MIN, OWNER, T, setupMeetings } from "./meeting-fixtures";
import { GUEST, setupPasses } from "./pass-fixtures";

// Every path that books a real person's calendar used to write their name into the kernel label.
// deltat holds time only: the label is now an opaque reference and the person goes to booking-details.

const PEOPLE = ["Anna Example", "anna@example.com", "Gina Guest", "Wendy Web", "wendy@example.com"];

function expectNoPersonIn(labels: readonly (string | undefined)[]) {
  expect(labels.length).toBeGreaterThan(0);
  labels.forEach((label) => {
    expect(label === undefined || isOpaqueRef(label)).toBe(true);
    PEOPLE.forEach((p) => expect(label ?? "").not.toContain(p));
  });
}

describe("meeting requests", () => {
  test("approving books an opaque label and writes the requester's name, email and note app-side", async () => {
    const { service, ask, state, details } = setupMeetings();
    const asked = await ask({ note: "About the lease" });
    if (!asked.ok) throw new Error(asked.error);
    const approved = await service.approve({ requestId: asked.value.id, owner: OWNER });
    if (!approved.ok || approved.value.decision.status !== "approved") throw new Error("not approved");
    expectNoPersonIn(state.bookings.map((b) => b.label));
    expect(await details.get(approved.value.decision.bookingId)).toMatchObject({
      calendarId: "cal1",
      account: ANNA,
      name: "Anna Example",
      email: "anna@example.com",
      note: "About the lease",
      source: "meeting_request",
    });
  });
});

describe("booking passes", () => {
  test("booking with a pass books an opaque label and writes the guest's name and note app-side", async () => {
    const { passes, mint, state, details } = setupPasses();
    const { token } = mint();
    const held = await passes.hold({ token, caller: GUEST, start: T });
    if (!held.ok) throw new Error(held.error);
    const booked = await passes.book({ token, caller: GUEST, holdId: held.value.holdId, bookedBy: "Gina Guest", note: "Bring the forms" });
    if (!booked.ok) throw new Error(booked.error);
    expectNoPersonIn(state.bookings.map((b) => b.label));
    expect(await details.get(booked.value.bookingId)).toMatchObject({ account: GUEST, name: "Gina Guest", email: null, note: "Bring the forms", source: "pass" });
  });

  test("the owner's pass list still says who booked, read from booking-details", async () => {
    const { passes, mint } = setupPasses();
    const { token, pass } = mint();
    const held = await passes.hold({ token, caller: GUEST, start: T });
    if (!held.ok) throw new Error(held.error);
    await passes.book({ token, caller: GUEST, holdId: held.value.holdId, bookedBy: "Gina Guest" });
    const listed = await passes.list({ owner: OWNER });
    if (!listed.ok) throw new Error(listed.error);
    expect(listed.value.find((p) => p.id === pass.id)?.bookings.map((b) => b.bookedBy)).toEqual(["Gina Guest"]);
  });
});

describe("the public booking page", () => {
  const holdAt = async (deps: HoldDeps, start: number) => {
    const held = await holdSlot(deps, "cal1", start, start + 30 * MIN, ANNA);
    if (!held.ok) throw new Error(held.error);
    return held.value.holdId;
  };

  test("confirming books an opaque label and writes the account, name and email app-side", async () => {
    const deps = setupMeetings({ mode: "instant" });
    const booked = await commitHold(deps, "cal1", await holdAt(deps, T), "Wendy Web", "wendy@example.com", ANNA);
    if (!booked.ok) throw new Error(booked.error);
    expectNoPersonIn(deps.state.bookings.map((b) => b.label));
    expect(await deps.details.get(booked.value.bookingId)).toMatchObject({
      account: ANNA,
      name: "Wendy Web",
      email: "wendy@example.com",
      source: "web",
    });
  });

  test("the details are written before the kernel booking, and gone again when the kernel refuses", async () => {
    const bookedAtPut: number[] = [];
    const meetings = setupMeetings({ mode: "instant" });
    const spy: BookingDetailsStore = {
      ...meetings.details,
      put: async (...d) => {
        bookedAtPut.push(meetings.state.bookings.length);
        return meetings.details.put(...d);
      },
    };
    const deps = { ...meetings, details: spy };
    expect((await commitHold(deps, "cal1", await holdAt(deps, T), "Wendy Web", null, ANNA)).ok).toBe(true);
    expect(bookedAtPut).toEqual([0]);

    meetings.state.commitFails = true;
    expect((await commitHold(deps, "cal1", await holdAt(deps, T + 60 * MIN), "Wendy Web", null, ANNA)).ok).toBe(false);
    expect((await deps.details.forAccount(ANNA)).map((d) => d.bookingId)).toEqual(meetings.state.bookings.map((b) => b.id));
  });

  test("an email that is not one is refused before anything is booked", async () => {
    const deps = setupMeetings({ mode: "instant" });
    expect((await commitHold(deps, "cal1", await holdAt(deps, T), "Wendy Web", "not an email", ANNA)).ok).toBe(false);
    expect(deps.state.bookings).toEqual([]);
  });
});
