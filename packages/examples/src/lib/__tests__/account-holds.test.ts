import { describe, expect, test } from "bun:test";
import { commitHold, holdSlot, releaseHold } from "../bookable-service";
import { openOpenHolds, type OpenHold } from "../open-holds";
import { ANNA, BEN, MIN, OWNER, T, setupMeetings, tmpPath } from "./meeting-fixtures";

// On a calendar that asks for sign-in or has a price, a hold and the booking it becomes belong to the
// account that placed it, and an account has at most two holds open, counted across all calendars.

const GONE = "That hold is not open any more. Pick the time again.";
const at = (i: number) => T + i * 30 * MIN;

/** "cal1" asks for sign-in, "paid" has a price with sign-in switched off, "open" takes anyone. */
function setup() {
  const deps = setupMeetings({ mode: "instant" });
  deps.registry.register({ id: "paid", name: "Court", slotMinutes: 30, timezone: "UTC", owner: OWNER });
  deps.registry.updateOwned("paid", OWNER, { requireLoginToBook: false, priceCents: 4000 });
  deps.registry.register({ id: "open", name: "Desk", slotMinutes: 30, timezone: "UTC", owner: OWNER });
  deps.registry.updateOwned("open", OWNER, { requireLoginToBook: false });
  for (const id of ["paid", "open"]) deps.state.resources.set(id, { id, parentId: null, name: null, capacity: 1, bufferAfter: null });
  const hold = (calendar: string, i: number, account: string | null) => holdSlot(deps, calendar, at(i), at(i + 1), account);
  const held = async (calendar: string, i: number, account: string | null) => {
    const result = await hold(calendar, i, account);
    if (!result.ok) throw new Error(result.error);
    return result.value.holdId;
  };
  const book = (calendar: string, holdId: string, account: string | null) => commitHold(deps, calendar, holdId, "Wendy Web", null, account);
  return { deps, hold, held, book };
}

describe("whose hold it is", () => {
  test("a signed-out visitor can neither hold nor book on a calendar with a price, whatever its switch says", async () => {
    const { deps, hold, held, book } = setup();
    expect(await hold("paid", 0, null)).toEqual({ ok: false, error: "SIGN_IN_REQUIRED" });
    expect(deps.state.placed).toEqual([]);
    expect(await book("paid", await held("paid", 0, ANNA), null)).toEqual({ ok: false, error: "SIGN_IN_REQUIRED", isLost: true });
  });

  test("someone else who knows the hold's id cannot book it, and its owner still can", async () => {
    const { deps, held, book } = setup();
    const holdId = await held("paid", 0, ANNA);
    expect(await book("paid", holdId, BEN)).toEqual({ ok: false, error: GONE, isLost: true });
    expect(deps.state.bookings).toEqual([]);
    const booked = await book("paid", holdId, ANNA);
    if (!booked.ok) throw new Error(booked.error);
    expect(await deps.details.get(booked.value.bookingId)).toMatchObject({ account: ANNA, name: "Wendy Web" });
  });

  test("a hold books only on the calendar it was placed on", async () => {
    const { deps, held, book } = setup();
    expect(await book("cal1", await held("open", 0, null), ANNA)).toEqual({ ok: false, error: GONE, isLost: true });
    expect(deps.state.bookings).toEqual([]);
  });

  test("a visitor's hold cannot be booked once the calendar has a price, not even after signing in", async () => {
    const { deps, held, book } = setup();
    const holdId = await held("open", 0, null);
    deps.registry.updateOwned("open", OWNER, { priceCents: 4000 });
    expect(await book("open", holdId, ANNA)).toEqual({ ok: false, error: GONE, isLost: true });
  });

  test("a free calendar still takes visitors, and one who signs in halfway keeps the hold", async () => {
    const { deps, held, book } = setup();
    const first = await book("open", await held("open", 0, null), null);
    const second = await book("open", await held("open", 1, null), ANNA);
    if (!first.ok || !second.ok) throw new Error("a visitor's hold was refused");
    expect((await deps.details.get(first.value.bookingId))?.account).toBeNull();
    expect((await deps.details.get(second.value.bookingId))?.account).toBeNull();
  });

  test("whoever was signed in finds the booking in their list, on a free calendar that takes visitors too", async () => {
    const { deps, held, book } = setup();
    const booked = await book("open", await held("open", 0, ANNA), ANNA);
    if (!booked.ok) throw new Error(booked.error);
    expect((await deps.details.get(booked.value.bookingId))?.account).toBe(ANNA);
  });
});

describe("two open holds for each account", () => {
  test("fifty requests at the same instant end at two, across calendars, and nobody else is affected", async () => {
    const { deps, hold } = setup();
    deps.state.latencyMs = 5;
    const results = await Promise.all(Array.from({ length: 50 }, (_, i) => hold(i % 2 ? "paid" : "cal1", i, ANNA)));
    expect(results.filter((r) => r.ok).length).toBe(2);
    expect(deps.state.placed.length).toBe(2);
    expect((await hold("paid", 60, BEN)).ok).toBe(true);
  });

  test("the refusal says what to do and how long it takes", async () => {
    const { hold } = setup();
    await hold("paid", 0, ANNA);
    await hold("paid", 1, ANNA);
    expect(await hold("paid", 2, ANNA)).toEqual({
      ok: false,
      error: "You are already holding 2 times. Book one or go back from it, or try again in 5 minutes.",
    });
  });

  test("booking a hold, giving it back or being refused one makes room again", async () => {
    const { deps, hold, held, book } = setup();
    const first = await held("paid", 0, ANNA);
    const second = await held("paid", 1, ANNA);
    await book("paid", first, ANNA);
    await releaseHold(deps, "paid", second);
    deps.state.holdFails = true;
    for (const i of [2, 3, 4]) expect(await hold("paid", i, ANNA)).toMatchObject({ error: "That time could not be held. Pick another." });
    deps.state.holdFails = false;
    expect((await hold("paid", 5, ANNA)).ok).toBe(true);
    expect((await hold("paid", 6, ANNA)).ok).toBe(true);
  });

  test("a hold deltat may still have keeps counting until someone knows it is gone", async () => {
    const { deps, hold, held } = setup();
    const first = await held("paid", 0, ANNA);
    await held("paid", 1, ANNA);
    deps.state.releaseFails = "reset";
    await releaseHold(deps, "paid", first);
    expect((await hold("paid", 2, ANNA)).ok).toBe(false);
    deps.state.releaseFails = "gone";
    await releaseHold(deps, "paid", first);
    expect((await hold("paid", 2, ANNA)).ok).toBe(true);
  });
});

describe("a confirmation whose answer got lost", () => {
  test("is found again and recorded for the account, never told as failed", async () => {
    const { deps, held, book } = setup();
    const holdId = await held("paid", 0, ANNA);
    deps.state.commitReplyLost = true;
    const booked = await book("paid", holdId, ANNA);
    if (!booked.ok) throw new Error(booked.error);
    expect((await deps.details.get(booked.value.bookingId))?.account).toBe(ANNA);
  });

  test("says so when nobody can tell, and the hold keeps counting", async () => {
    const { deps, hold, held, book } = setup();
    const holdId = await held("paid", 0, ANNA);
    await held("paid", 1, ANNA);
    deps.state.commitReplyLost = true;
    deps.state.readsFail = true;
    expect(await book("paid", holdId, ANNA)).toMatchObject({ ok: false, error: expect.stringContaining("may have gone through") });
    expect((await hold("paid", 2, ANNA)).ok).toBe(false);
  });
});

describe("the record of open holds", () => {
  const hold = (over: Partial<OpenHold> = {}): OpenHold => ({
    ...{ holdId: "h1", calendarId: "paid", start: T, end: at(1), expiresAt: 1_000, account: ANNA, more: [], label: "ref_1" },
    ...{ heldAt: 0, cancel: { kind: "until", hours: 24 }, isPaying: false },
    ...over,
  });

  test("survives a restart, so a deploy neither loses a hold nor resets the limit", () => {
    const path = tmpPath(`open_holds_${crypto.randomUUID()}`);
    const before = openOpenHolds(path, { now: () => 0 });
    before.open(hold());
    before.open(hold({ holdId: "h2" }));
    const after = openOpenHolds(path, { now: () => 0 });
    expect(after.get("h1")).toEqual(hold());
    expect(after.open(hold({ holdId: "h3" }))).toEqual({ ok: false, why: "site", freeAt: 1_000 });
  });

  test("a hold from before the rules asks for nothing it did not ask then", async () => {
    const path = tmpPath(`open_holds_${crypto.randomUUID()}`);
    const { label: _label, heldAt: _heldAt, cancel: _cancel, more: _more, isPaying: _isPaying, ...older } = hold();
    await Bun.write(path, JSON.stringify({ rows: [older, hold({ holdId: "h2", cancel: { kind: "never" } })] }));
    const holds = openOpenHolds(path, { now: () => 0 });
    expect(holds.get("h1")).toEqual({ ...older, more: [], label: expect.stringMatching(/^ref_/), heldAt: 0, cancel: { kind: "always" }, isPaying: false });
    expect(holds.get("h2")?.cancel).toEqual({ kind: "never" });
  });

  test("forgets a hold the moment it runs out", () => {
    const clock = { now: 0 };
    const holds = openOpenHolds(tmpPath(`open_holds_${crypto.randomUUID()}`), { now: () => clock.now });
    holds.open(hold());
    holds.open(hold({ holdId: "h2", expiresAt: 2_000 }));
    clock.now = 1_000;
    expect(holds.get("h1")).toBeUndefined();
    expect(holds.open(hold({ holdId: "h3", expiresAt: 3_000 }))).toEqual({ ok: true });
    expect(holds.on(["paid"]).map((h) => h.holdId)).toEqual(["h2", "h3"]);
    expect(holds.open(hold({ holdId: "h4", expiresAt: 3_000 }))).toEqual({ ok: false, why: "site", freeAt: 2_000 });
  });

  test("a damaged file starts empty: open holds must be placed again, none is handed to the wrong person", async () => {
    const path = tmpPath(`open_holds_${crypto.randomUUID()}`);
    await Bun.write(path, '{"rows":[{"holdId":"h1"');
    expect(openOpenHolds(path, { now: () => 0 }).get("h1")).toBeUndefined();
  });
});
