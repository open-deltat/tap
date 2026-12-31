import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { commitHold, holdTogether } from "../bookable-service";
import type { BookingDetailsStore } from "../booking-details";
import { bookHeld } from "../book-held";
import { withFullDisk } from "./database-fixtures";
import { ANNA, MIN, OWNER, T, setupMeetings, tmpPath } from "./meeting-fixtures";
import { GUEST, setupPasses } from "./pass-fixtures";
import { setupPurchases } from "./purchase-fixtures";

// Nobody may be told "booked" by a site that cannot write down who it was.

const END = T + 30 * MIN;
/** Every store of the fixtures is in this folder, and so in the one database that is full. */
const whileFull = (work: () => Promise<void>) => withFullDisk(tmpPath("any"), work);

/** Who booked cannot be written down, and all else can: the disk filled up a moment ago. */
const cannotPut = (details: BookingDetailsStore): BookingDetailsStore => ({
  ...details,
  put: async () => {
    throw new Error("database or disk is full");
  },
});

const logged = { errors: spyOn(console, "error") };
beforeEach(() => void (logged.errors = spyOn(console, "error").mockImplementation(() => {})));
afterEach(() => logged.errors.mockRestore());

describe("the booking page", () => {
  const held = async (deps: ReturnType<typeof setupMeetings>) => {
    const hold = await holdTogether(deps, ["cal1"], T, END, ANNA);
    if (!hold.ok) throw new Error(hold.error);
    return hold.value.holdId;
  };

  test("a new hold is refused, deltat is not asked, and it works again once there is room", async () => {
    const deps = setupMeetings({ mode: "instant" });
    await whileFull(async () => {
      const refused = await holdTogether(deps, ["cal1"], T, END, ANNA);
      expect(refused).toEqual({ ok: false, error: expect.stringContaining("cannot save bookings right now, so nothing was held") });
    });
    expect(deps.state.placed).toEqual([]);
    // What was refused does not count as one of the two that an account can hold.
    await held(deps);
    expect((await holdTogether(deps, ["cal1"], END, END + 30 * MIN, ANNA)).ok).toBe(true);
  });

  test("a disk that fills between hold and booking books nothing, and the hold can still be booked later", async () => {
    const deps = setupMeetings({ mode: "instant" });
    const holdId = await held(deps);
    await whileFull(async () => {
      const refused = await commitHold(deps, "cal1", holdId, "Wendy Web", "wendy@example.com", ANNA);
      expect(refused).toEqual({ ok: false, error: expect.stringContaining("cannot save bookings right now, so nothing was booked") });
    });
    expect(deps.state.bookings).toEqual([]);
    const booked = await commitHold(deps, "cal1", holdId, "Wendy Web", "wendy@example.com", ANNA);
    if (!booked.ok) throw new Error(booked.error);
    expect(await deps.details.get(booked.value.bookingId)).toMatchObject({ name: "Wendy Web", account: ANNA });
  });

  test("two people at once on the same hold: one books it, and its row stays", async () => {
    const deps = setupMeetings({ mode: "instant" });
    const holdId = await held(deps);
    const answers = await Promise.all([1, 2].map(() => commitHold(deps, "cal1", holdId, "Wendy Web", null, ANNA)));
    expect(answers.filter((a) => a.ok)).toHaveLength(1);
    expect((await deps.details.forAccount(ANNA)).map((d) => d.bookingId)).toEqual(deps.state.bookings.map((b) => b.id));
  });

  test("an answer nobody can settle keeps who it was, since the booking may be there", async () => {
    const deps = setupMeetings({ mode: "instant" });
    const holdId = await held(deps);
    deps.state.commitReplyLost = true;
    deps.state.readsFail = true;
    expect((await commitHold(deps, "cal1", holdId, "Wendy Web", null, ANNA)).ok).toBe(false);
    expect((await deps.details.forAccount(ANNA)).map((d) => d.bookingId)).toEqual(deps.state.bookings.map((b) => b.id));
  });
});

describe("several booked in one go", () => {
  const who = { account: ANNA, name: "Wendy Web", email: null, note: null, source: "web", createdAt: T } as const;
  const target = { resourceId: "cal1", holdId: "h1", start: T, end: END, label: "ref_1", more: [{ calendarId: "cal2", holdId: "h2" }] };

  test("each has its row, and a second try that is refused takes none of them away", async () => {
    const { dt, details, state } = setupMeetings();
    expect((await bookHeld({ dt, details }, target, who)).kind).toBe("booked");
    expect((await bookHeld({ dt, details }, target, who)).kind).toBe("not_booked");
    const rows = await details.forAccount(ANNA);
    expect(rows.map((d) => d.bookingId).sort()).toEqual(state.bookings.map((b) => b.id).sort());
    expect(rows.map((d) => d.calendarId).sort()).toEqual(["cal1", "cal2"]);
  });
});

describe("a meeting request", () => {
  test("is not approved, stays pending, and its time is given back", async () => {
    const meetings = setupMeetings();
    const asked = await meetings.ask();
    if (!asked.ok) throw new Error(asked.error);
    await whileFull(async () => {
      const refused = await meetings.service.approve({ requestId: asked.value.id, owner: OWNER });
      expect(refused).toEqual({ ok: false, error: expect.stringContaining("nothing was booked") });
    });
    expect(meetings.state.bookings).toEqual([]);
    expect(meetings.state.released).toEqual(meetings.state.holds);
    expect((await meetings.service.approve({ requestId: asked.value.id, owner: OWNER })).ok).toBe(true);
  });

  test("whose approval cannot be written down is not left booked", async () => {
    const meetings = setupMeetings();
    const asked = await meetings.ask();
    if (!asked.ok) throw new Error(asked.error);
    const decide = spyOn(meetings.store, "decide").mockImplementationOnce(() => {
      throw new Error("database or disk is full");
    });
    const refused = await meetings.service.approve({ requestId: asked.value.id, owner: OWNER });
    expect(refused).toEqual({ ok: false, error: expect.stringContaining("nothing was booked") });
    expect(meetings.state.cancelled).toEqual(meetings.state.bookings.map((b) => b.id));
    expect(await meetings.details.forAccount(ANNA)).toEqual([]);
    decide.mockRestore();
    expect((await meetings.service.approve({ requestId: asked.value.id, owner: OWNER })).ok).toBe(true);
  });
});

describe("a booking pass", () => {
  test("holds nothing, and gives back what deltat already held", async () => {
    const { passes, mint, state } = setupPasses();
    const { token } = mint();
    await whileFull(async () => {
      const refused = await passes.hold({ token, caller: GUEST, start: T });
      expect(refused).toEqual({ ok: false, error: expect.stringContaining("nothing was held") });
    });
    expect(state.released).toEqual(state.holds);
    expect((await passes.hold({ token, caller: GUEST, start: T })).ok).toBe(true);
  });

  test("books nothing and still works afterwards", async () => {
    const { passes, mint, state, details } = setupPasses();
    const { token } = mint();
    const held = await passes.hold({ token, caller: GUEST, start: T });
    if (!held.ok) throw new Error(held.error);
    const book = () => passes.book({ token, caller: GUEST, holdId: held.value.holdId, bookedBy: "Gina Guest" });
    await whileFull(async () => {
      expect(await book()).toEqual({ ok: false, error: expect.stringContaining("nothing was booked") });
    });
    expect(state.bookings).toEqual([]);
    const booked = await book();
    if (!booked.ok) throw new Error(booked.error);
    expect(await details.get(booked.value.bookingId)).toMatchObject({ name: "Gina Guest" });
  });

  test("whose last write fails says that it booked, and books nothing more", async () => {
    const { passes, mint, state, store } = setupPasses();
    const { token } = mint({ uses: 2 });
    const held = await passes.hold({ token, caller: GUEST, start: T });
    if (!held.ok) throw new Error(held.error);
    const finish = spyOn(store, "finishSpend").mockImplementation(() => {
      throw new Error("database or disk is full");
    });
    const booked = await passes.book({ token, caller: GUEST, holdId: held.value.holdId, bookedBy: "Gina Guest" });
    finish.mockRestore();
    expect(booked).toMatchObject({ ok: true, value: { bookingId: state.bookings[0]?.id, usesLeft: 0 } });
    expect((await passes.hold({ token, caller: GUEST, start: END })).ok).toBe(false);
  });
});

describe("a time paid by card", () => {
  test("paid while the disk is full: nobody reads that it worked until it is written down who it was", async () => {
    const f = setupPurchases();
    const { payments } = f.server();
    const holdId = await f.hold(payments);
    const started = await f.start(payments, holdId);
    if (!started.ok) throw new Error(started.error);
    await whileFull(async () => {
      f.cards.pay(started.value.url);
      await payments.settleAll();
      expect(await payments.status(ANNA, holdId)).not.toMatchObject({ value: { kind: "paid" } });
      expect((await f.books()).charged).toBe(0);
    });
    await payments.settleAll();
    expect(await payments.status(ANNA, holdId)).toMatchObject({ ok: true, value: { kind: "paid" } });
    expect(await f.books()).toEqual({ charged: 1, reserved: 0, bookings: 1 });
    expect((await f.details.forAccount(ANNA)).map((d) => d.name)).toEqual(["Anna Example"]);
  });
});

test("nothing is booked where only who books cannot be written down", async () => {
  const { dt, details, state } = setupMeetings();
  const target = { resourceId: "cal1", holdId: "h1", start: T, end: END, label: "ref_1" };
  const who = { account: null, name: "Wendy Web", email: null, note: null, source: "web", createdAt: T } as const;
  expect(await bookHeld({ dt, details: cannotPut(details) }, target, who)).toMatchObject({ kind: "not_written", refusal: { error: expect.stringContaining("cannot save bookings") } });
  expect(state.bookings).toEqual([]);
});
