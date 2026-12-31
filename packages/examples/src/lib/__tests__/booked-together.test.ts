import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { commitHold, releaseHold } from "../bookable-service";
import { DEFAULT_RULES } from "../booking-rules";
import { mostTogetherAt } from "../floor-plan";
import { cancelMyBooking, listMyBookings } from "../my-bookings";
import { cancelOwnedBooking, getOwnedCalendar } from "../owned-calendar-service";
import { ANNA, BEN, MIN, T } from "./meeting-fixtures";
import { MANY_WRITES_MS, PRICE, dieEverywhere, setupPurchases } from "./purchase-fixtures";

setDefaultTimeout(MANY_WRITES_MS);

// Several seats in one go: one hold, one price, one booking in the list, one cancel, and never half of it.

const THREE = ["seat1", "seat2", "seat3"];
/** The cinema of the fixtures, with nobody taking cards. */
function free() {
  const f = setupPurchases();
  const deps = { dt: f.dt, registry: f.registry, openHolds: f.openHolds, requests: f.requests, details: f.details, payments: f.payments, cancelling: f.cancelling, mail: f.mail, now: f.now };
  const mine = { ...deps, meetings: f.service, notify: async (n: (typeof f.notices)[number]) => void f.notices.push(n) };
  const hold = (ids: readonly string[], account: string | null = ANNA, at = T) => f.holdSeats(f.payments, ids, account, at);
  const book = async (ids: readonly string[], account = ANNA) => {
    const held = await hold(ids, account);
    return held.ok ? commitHold(deps, ids[0] ?? "", held.value.holdId, "Anna Example", null, account) : held;
  };
  const booked = async () => (await Promise.all(THREE.map((id) => f.dt.bookings.get(id)))).flat();
  return { ...f, deps, mine, hold, book, booked };
}

describe("holding several at once", () => {
  test("a group is one of the two holds an account may have open", async () => {
    const f = free();
    expect((await f.hold(["seat1", "seat2"])).ok).toBe(true);
    expect((await f.hold(["seat3"])).ok).toBe(true);
    expect(await f.hold(["seat4"], ANNA, T + 60 * MIN)).toMatchObject({ ok: false, error: expect.stringContaining("already holding 2") });
    expect((await f.hold(["seat4"], BEN)).ok).toBe(true);
  });

  test("nobody holds more than a quarter of a place, not with two holds either", async () => {
    const f = free();
    expect(await f.hold(["seat1", "seat2", "seat3", "seat4"])).toMatchObject({ ok: false, error: expect.stringContaining("can have 3 here") });
    expect((await f.hold(["seat1", "seat2"])).ok).toBe(true);
    expect((await f.hold(["seat3", "seat4"])).ok).toBe(false);
    expect((await f.hold(["seat3"])).ok).toBe(true);
    expect(f.state.placed).toHaveLength(3);
    const most = (tables: number, mostTogether: number | null = null) =>
      mostTogetherAt({ rules: { ...DEFAULT_RULES, mostTogether }, floor: { items: Array.from({ length: tables }) } });
    expect([1, 4, 11, 12, 20, 40, 300].map((tables) => most(tables))).toEqual([2, 2, 2, 3, 5, 10, 10]);
    expect(most(300, 1)).toBe(1);
    expect(most(12, 8)).toBe(8);
  });

  test("the owner says how many instead, and each plan has its own number", async () => {
    const f = free();
    f.registry.updateOwned("cinema", BEN, { rules: { ...DEFAULT_RULES, mostTogether: 1 } });
    expect(await f.hold(["seat1", "seat2"])).toMatchObject({ ok: false, error: expect.stringContaining("have 1 here") });
    expect((await f.hold(["seat1"])).ok).toBe(true);
    f.registry.updateOwned("cinema", BEN, { rules: { ...DEFAULT_RULES, mostTogether: 5 } });
    expect((await f.hold(["seat2", "seat3", "seat4", "seat5"])).ok).toBe(true);
    expect((await f.hold(["seat6"], BEN)).ok).toBe(true);
  });

  test("nor has more than a quarter of it at one time once they are booked, and another time is another evening", async () => {
    const f = free();
    await f.book(["seat1", "seat2"]);
    expect(await f.hold(["seat3", "seat4"])).toMatchObject({ ok: false, error: expect.stringContaining("have 3 here at the same time") });
    // A refused one does not count as open.
    expect((await f.book(["seat3"])).ok).toBe(true);
    expect((await f.hold(["seat4"])).ok).toBe(false);
    expect((await f.hold(["seat4", "seat5", "seat6"], BEN)).ok).toBe(true);
    expect((await f.hold(["seat4", "seat5", "seat6"], ANNA, T + 60 * MIN)).ok).toBe(true);
  });

  test("many at once end at that quarter too", async () => {
    const f = free();
    f.state.latencyMs = 1;
    await Promise.all(
      Array.from({ length: 30 }, async (_, i) => {
        await Bun.sleep(i % 7);
        return f.book([`seat${(i % 12) + 1}`]);
      })
    );
    const all = await Promise.all(Array.from({ length: 12 }, (_, i) => f.dt.bookings.get(`seat${i + 1}`)));
    expect(all.flat().length).toBeGreaterThan(0);
    expect(all.flat().length).toBeLessThanOrEqual(3);
  });

  test("the owner fills their own place for the guests who phone", async () => {
    const f = free();
    for (const ids of [["seat1", "seat2", "seat3", "seat4", "seat5"], ["seat6", "seat7"]]) expect((await f.book(ids, BEN)).ok).toBe(true);
  });

  test("a refused group leaves nothing held and counts for nothing", async () => {
    const f = free();
    f.state.holdFails = true;
    expect(await f.hold(THREE)).toMatchObject({ ok: false, error: expect.stringContaining("none was held") });
    f.state.holdFails = false;
    expect((await f.hold(THREE)).ok).toBe(true);
  });

  test("only what is on one plan, each once, and not without end", async () => {
    const f = free();
    f.registry.updateOwned("court", BEN, { priceCents: null });
    const odd = [[], ["seat1", "seat1"], ["seat1", "court"], ["court", "cal1"], ["seat1", "nowhere"], ["cinema", "seat1"], Array.from({ length: 5_000 }, (_, i) => `seat${i}`)];
    for (const ids of odd) expect({ ids: ids.length, ok: (await f.hold(ids)).ok }).toEqual({ ids: ids.length, ok: false });
    expect(f.state.placed).toEqual([]);
  });

  test("giving it back gives all of it back", async () => {
    const f = free();
    const held = await f.hold(THREE);
    if (!held.ok) throw new Error(held.error);
    await releaseHold(f.deps, "cinema", held.value.holdId);
    expect(f.state.released.sort()).toEqual(f.state.placed.map((h) => h.id).sort());
    expect((await f.hold(THREE)).ok).toBe(true);
  });
});

describe("booked together", () => {
  test("is one entry in the list, and cancelling it cancels all and tells the owner once", async () => {
    const f = free();
    const done = await f.book(THREE);
    if (!done.ok) throw new Error(done.error);
    const list = await listMyBookings(f.mine, ANNA);
    expect(list).toMatchObject({ ok: true, value: [{ calendarName: "Screen 1, SEAT1, SEAT2, SEAT3" }] });
    // Two tabs, each with another of the three.
    const ids = (await f.booked()).map((b) => b.id);
    const cancelled = await Promise.all(ids.map((id) => cancelMyBooking(f.mine, ANNA, id)));
    expect(cancelled.some((c) => c.ok)).toBe(true);
    expect(await f.booked()).toEqual([]);
    expect(f.notices).toHaveLength(1);
    expect(f.notices[0]?.text).toContain("SEAT1, SEAT2, SEAT3");
    expect(await f.details.forAccount(ANNA)).toEqual([]);
  });

  test("who booked is written for all of them in one step", async () => {
    const f = free();
    const puts: string[][] = [];
    const details = { ...f.details, put: async (...rows: Parameters<typeof f.details.put>) => (puts.push(rows.map((r) => r.calendarId)), f.details.put(...rows)) };
    const held = await f.hold(THREE);
    if (!held.ok) throw new Error(held.error);
    await commitHold({ ...f.deps, details }, "seat1", held.value.holdId, "Anna Example", null, ANNA);
    expect(puts).toEqual([THREE]);
  });

  test("cancelling leaves no table booked when only one of the group's rows is left", async () => {
    const f = free();
    await f.book(THREE);
    const [kept, ...lost] = await f.details.forAccount(ANNA);
    for (const { bookingId } of lost) await f.details.erase({ bookingId });
    expect(await cancelMyBooking(f.mine, ANNA, kept?.bookingId ?? "")).toEqual({ ok: true, value: null });
    expect(await f.booked()).toEqual([]);
  });

  test("the site dies among the cancels: the guest was told cancelled, and the next start makes it so", async () => {
    const f = free();
    await f.book(THREE);
    const [first] = await f.booked();
    f.state.cancelFails = "not_sent";
    expect(await cancelMyBooking(f.mine, ANNA, first?.id ?? "")).toEqual({ ok: true, value: null });
    expect(await f.booked()).toHaveLength(3);
    f.state.cancelFails = null;
    await f.cancelling.finish();
    expect(await f.booked()).toEqual([]);
  });

  test("the owner sees who sits together, and cancelling one seat cancels the group and nobody else", async () => {
    const f = free();
    await f.book(["seat1", "seat2"]);
    await f.book(["seat3"], BEN);
    const seen = await getOwnedCalendar(f.deps, { id: "cinema", owner: BEN });
    if (!seen.ok) throw new Error(seen.error);
    const second = seen.value.bookings.find((b) => b.resourceId === "seat2");
    expect(second?.alongWith).toEqual(["seat1"]);
    expect(seen.value.bookings.find((b) => b.resourceId === "seat3")?.alongWith).toEqual([]);
    await cancelOwnedBooking({ ...f.deps, meetings: f.service }, { id: "cinema", owner: BEN, bookingId: second?.id ?? "" });
    expect((await f.booked()).map((b) => b.resourceId)).toEqual(["seat3"]);
  });

  test("the answer to the booking got lost: all of it is found again", async () => {
    const f = free();
    f.state.commitReplyLost = true;
    expect((await f.book(THREE)).ok).toBe(true);
    const rows = await f.details.forAccount(ANNA);
    expect(rows.map((r) => r.bookingId).sort()).toEqual((await f.booked()).map((b) => b.id).sort());
  });

  test("a booking that lands late finds a hold gone and books nothing at all", async () => {
    const f = free();
    f.state.commitNotSent = true;
    expect((await f.book(THREE)).ok).toBe(false);
    expect(await f.booked()).toEqual([]);
    expect(f.state.released).toHaveLength(3);
  });
});

describe("paid together", () => {
  test("one price, the sum, and one refund of all of it", async () => {
    const f = setupPurchases();
    const { payments } = f.server();
    // One at the calendar's price, one that costs nothing, one dearer. The free one is picked first.
    const holdId = await f.paidSeats(payments, ["seat11", "seat1", "seat12"]);
    expect(await payments.view(ANNA, holdId)).toMatchObject({ ok: true, value: { title: "Screen 1, SEAT11, SEAT1, SEAT12", amountCents: PRICE + 3_000, status: { kind: "paid" } } });
    expect(await f.books()).toEqual({ charged: 1, reserved: 0, bookings: 3 });

    const deps = { dt: f.dt, registry: f.registry, details: f.details, payments, cancelling: f.cancelling, meetings: f.service, notify: async () => {}, mail: f.mail, now: () => f.clock.now };
    const list = await listMyBookings(deps, ANNA);
    expect(list).toMatchObject({ ok: true, value: [{ paid: { amountCents: PRICE + 3_000 } }] });
    const [last] = await f.dt.bookings.get("seat12");
    expect(await cancelMyBooking(deps, ANNA, last?.id ?? "")).toEqual({ ok: true, value: null });
    await payments.settleAll();
    expect(await f.books()).toEqual({ charged: 0, reserved: 0, bookings: 0 });
  });

  test("a group with one paid seat cannot be booked without paying", async () => {
    const f = setupPurchases();
    const { payments } = f.server();
    const held = await f.holdSeats(payments, ["seat11", "seat1"]);
    if (!held.ok) throw new Error(held.error);
    const deps = { dt: f.dt, registry: f.registry, openHolds: f.openHolds, requests: f.requests, details: f.details, payments, mail: f.mail, now: f.now };
    expect(await commitHold(deps, "seat11", held.value.holdId, "Anna", null, ANNA)).toMatchObject({ ok: false, error: expect.stringContaining("paid by card") });
  });

  test("the server dies at any step: all booked and charged once, or nothing at all", async () => {
    const ends = await dieEverywhere(async (f, kill) => {
      const { payments } = f.server(kill);
      await f.paidSeats(payments, THREE);
      await payments.settleAll();
    });
    expect(ends.length).toBeGreaterThan(15);
    for (const e of ends) expect([{ charged: 1, reserved: 0, bookings: 3 }, { charged: 0, reserved: 0, bookings: 0 }]).toContainEqual(e.books);
    expect(ends.some((e) => e.books.bookings === 3)).toBe(true);
  });

  test("the server dies at any step of a cancel: all kept and paid, or all gone and refunded", async () => {
    const ends = await dieEverywhere(async (f, kill) => {
      const before = f.server().payments;
      await f.paidSeats(before, THREE);
      await before.settleAll();
      const { payments } = f.server(kill);
      const [middle] = await f.dt.bookings.get("seat2");
      await cancelOwnedBooking({ dt: f.dt, registry: f.registry, details: f.details, payments, cancelling: f.cancelling, meetings: f.service, mail: f.mail }, { id: "cinema", owner: BEN, bookingId: middle?.id ?? "" });
      await payments.settleAll();
    });
    expect(ends.length).toBeGreaterThan(8);
    for (const e of ends) expect([{ charged: 1, reserved: 0, bookings: 3 }, { charged: 0, reserved: 0, bookings: 0 }]).toContainEqual(e.books);
  });
});
