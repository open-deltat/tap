import { describe, expect, test } from "bun:test";
import { closeForOnce, closedTimes, openAgain, MAX_CLOSED_DAYS } from "../closed-times";
import { wholeDay } from "../offered-times";
import { ANNA, NOW, OWNER, setupMeetings } from "./meeting-fixtures";

const BERLIN = "Europe/Berlin";
const clock = (ms: number) => new Date(ms).toLocaleString("sv-SE", { timeZone: BERLIN }).slice(0, 16);
const day = (after: number) => new Date(NOW + after * 86_400_000).toISOString().slice(0, 10);
const all = { items: null, fromDay: day(2), toDay: day(2), hours: null };

describe("a whole day", () => {
  const evening = { week: Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, [{ start: "18:00", end: "24:00" }, { start: "00:00", end: "02:00" }]])), timezone: BERLIN };
  const spanOf = (week: typeof evening, on: string) => {
    const span = wholeDay(week, on);
    return span && [clock(span.start), clock(span.end)];
  };
  test("is from midnight to midnight", () => {
    expect(spanOf({ ...evening, week: {} }, "2027-01-13")).toEqual(["2027-01-13 00:00", "2027-01-14 00:00"]);
  });
  test("takes the evening that begins on it to its end, and leaves the evening before alone", () => {
    expect(spanOf(evening, "2027-01-13")).toEqual(["2027-01-13 02:00", "2027-01-14 02:00"]);
  });
  test("around the clock is midnight to midnight as well", () => {
    const always = { ...evening, week: Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, [{ start: "00:00", end: "24:00" }]])) };
    expect(spanOf(always, "2027-01-13")).toEqual(["2027-01-13 00:00", "2027-01-14 00:00"]);
  });
});

describe("closing for once", () => {
  const setup = () => {
    const { registry, dt, state, clock } = setupMeetings({ mode: "instant" });
    const deps = { dt, registry, now: () => clock.now };
    const close = (input: unknown, owner = OWNER) => closeForOnce(deps, { id: "cal1", owner, close: input });
    const listed = async () => {
      const record = registry.get("cal1");
      return record ? closedTimes(dt, record, clock.now) : [];
    };
    return { deps, state, close, listed, clock };
  };

  test("closes it, says how many bookings stand, and opens it again", async () => {
    const { deps, state, close, listed } = setup();
    const noon = Date.parse(day(2)) + 12 * 3_600_000;
    state.seededBookings.push({ id: "b1", resourceId: "cal1", start: noon, end: noon + 1 });
    const closed = await close(all);
    if (!closed.ok) throw new Error(closed.error);
    expect(closed.value.stillBooked).toBe(1);
    const [one] = closed.value.closed;
    if (!one) throw new Error("nothing closed");
    expect(await listed()).toEqual([one]);
    expect(await openAgain(deps, { id: "cal1", owner: OWNER, closedId: one.id })).toEqual({ ok: true, value: null });
    expect(await listed()).toEqual([]);
  });

  test("counts who is just booking as well, and not a hold that ran out", async () => {
    const { deps, close, clock } = setup();
    const noon = Date.parse(day(2)) + 12 * 3_600_000;
    for (const [i, expiresAt] of [clock.now + 60_000, clock.now - 1].entries()) {
      await deps.dt.holds.place({ resourceId: "cal1", start: noon + i, end: noon + i + 1, expiresAt });
    }
    expect(await close(all)).toMatchObject({ ok: true, value: { stillBooked: 1 } });
  });

  test("asked twice, it is closed once", async () => {
    const { close, listed } = setup();
    await Promise.all([close(all), close(all), close({ ...all, hours: { from: "12:00", to: "13:00" } })]);
    expect(await listed()).toHaveLength(1);
  });

  test("only the owner can, and only on this calendar", async () => {
    const { deps, state, close } = setup();
    expect((await close(all, ANNA)).ok).toBe(false);
    state.blocked.push({ id: "elsewhere", resourceId: "someone-else", start: NOW, end: NOW + 1e9, blocking: true });
    state.blocked.push({ id: "hours", resourceId: "cal1", start: NOW, end: NOW + 1e9, blocking: false });
    for (const closedId of ["elsewhere", "hours", "nothing"]) expect((await openAgain(deps, { id: "cal1", owner: OWNER, closedId })).ok).toBe(false);
    expect(state.blocked).toHaveLength(2);
  });

  test("what cannot be meant is refused with the reason", async () => {
    const { close, state } = setup();
    const bad = [
      null,
      { ...all, items: ["cal1"] },
      { ...all, items: [] },
      { ...all, fromDay: "2027-02-30", toDay: "2027-02-30" },
      { ...all, fromDay: day(3) },
      { ...all, toDay: day(2 + MAX_CLOSED_DAYS) },
      { ...all, toDay: day(3), hours: { from: "10:00", to: "11:00" } },
      { ...all, hours: { from: "10:00", to: "10:00" } },
      { ...all, hours: { from: "25:00", to: "26:00" } },
      { ...all, fromDay: "2020-01-01", toDay: "2020-01-01" },
    ];
    for (const input of bad) expect({ input, ok: (await close(input)).ok }).toEqual({ input, ok: false });
    expect(state.blocked).toEqual([]);
  });

  test("closed times that are over are cleared away when the next one is added", async () => {
    const { close, state, clock } = setup();
    await close(all);
    clock.now += 10 * 86_400_000;
    await close({ ...all, fromDay: day(20), toDay: day(20) });
    expect(state.blocked).toHaveLength(1);
  });
});
