import { describe, expect, spyOn, test } from "bun:test";
import type { AvailabilitySlot, DeltaT } from "@open-deltat/client";
import { MAX_LOOKED_AT, MAX_RESULTS, searchCalendars, SLOTS_PER_RESULT, type SearchQuery } from "../calendar-search";
import { openBookableRegistry } from "../public-bookables";
import { setOwnedCalendarListing } from "../owned-calendar-service";
import { sliceIntoSlots, slotReadStart } from "../slots";
import { OWNER, tmpPath } from "./meeting-fixtures";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Wednesday 7 January 2026, 10:17:23 in Berlin. */
const NOW = Date.UTC(2026, 0, 7, 9, 17, 23);
const berlin = (day: number, hour: number) => Date.UTC(2026, 0, day, hour - 1);

const EVERYTHING: SearchQuery = { lat: 50.94, lon: 6.96, km: 25, kind: null, maxPriceCents: null, day: null, days: 7, from: "00:00", to: "24:00" };

/** Calendars around Cologne whose free time the test decides, cut at the window as deltat cuts it. */
function setup() {
  const registry = openBookableRegistry(tmpPath(`search_${crypto.randomUUID()}`));
  const free = new Map<string, AvailabilitySlot[]>();
  const asked: { resourceIds: string[]; start: number; end: number }[] = [];
  const state = { down: false };
  const dt = {
    resources: { find: async (id: string) => ({ id, parentId: null, name: null, capacity: 1, bufferAfter: null }) },
    availability: {
      getMany: async (q: { resourceIds: string[]; start: number; end: number }) => {
        asked.push(q);
        if (state.down) throw new Error("read ECONNRESET");
        return Object.fromEntries(
          q.resourceIds.map((id) => [
            id,
            (free.get(id) ?? []).filter((s) => s.end > q.start && s.start < q.end).map((s) => ({ start: Math.max(s.start, q.start), end: Math.min(s.end, q.end) })),
          ])
        );
      },
    },
  } as unknown as DeltaT;
  const add = (
    id: string,
    opts: { kind?: string; north?: number; price?: number | null; zone?: string; free?: AvailabilitySlot[]; listed?: boolean; minutes?: number; mode?: "request" } = {}
  ) => {
    registry.register({ id, name: `Calendar ${id}`, slotMinutes: opts.minutes ?? 60, timezone: opts.zone ?? "Europe/Berlin", owner: OWNER, priceCents: opts.price ?? null, bookingMode: opts.mode });
    if (opts.listed !== false) {
      const listed = setOwnedCalendarListing({ registry }, { id, owner: OWNER, listing: { kind: opts.kind ?? "sport/tennis-court", place: "Cologne", lat: 50.94 + (opts.north ?? 0), lon: 6.96 } });
      if (!listed.ok) throw new Error(listed.error);
    }
    free.set(id, opts.free ?? [{ start: berlin(8, 9), end: berlin(8, 17) }]);
  };
  const search = async (query: Partial<SearchQuery> = {}) => {
    const found = await searchCalendars({ dt, registry, now: () => NOW }, { ...EVERYTHING, ...query });
    if (!found.ok) throw new Error(found.error);
    return found.value;
  };
  const ids = async (query: Partial<SearchQuery> = {}) => (await search(query)).hits.map((h) => h.id);
  return { registry, dt, free, asked, state, add, search, ids };
}

describe("what a search finds", () => {
  test("only listed calendars, nearest first, within the range", async () => {
    const { add, ids } = setup();
    add("far", { north: 0.2 }); // 22 km
    add("near", { north: 0.01 });
    add("unlisted", { listed: false });
    add("outside", { north: 0.5 });
    expect(await ids()).toEqual(["near", "far"]);
    expect(await ids({ km: 5 })).toEqual(["near"]);
  });

  test("one kind, or a whole group", async () => {
    const { add, ids } = setup();
    add("tennis");
    add("squash", { kind: "sport/squash-court" });
    add("doctor", { kind: "health/doctor" });
    expect(await ids({ kind: "sport/squash-court" })).toEqual(["squash"]);
    expect((await ids({ kind: "sport" })).sort()).toEqual(["squash", "tennis"]);
    expect(await ids()).toHaveLength(3);
  });

  test("up to a price, where free of charge always fits", async () => {
    const { add, ids } = setup();
    add("free");
    add("ten", { price: 1_000 });
    add("thirty", { price: 3_000 });
    expect((await ids({ maxPriceCents: 1_000 })).sort()).toEqual(["free", "ten"]);
    expect(await ids({ maxPriceCents: 0 })).toEqual(["free"]);
  });

  test("nothing without a free time in the window, and the times are the ones inside it", async () => {
    const { add, search, ids } = setup();
    add("open");
    add("full", { free: [] });
    const { hits } = await search({ day: "2026-01-08", days: 1, from: "14:00", to: "16:30" });
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ id: "open", moreSlots: 0, slots: [14, 15].map((h) => ({ start: berlin(8, h), end: berlin(8, h + 1) })) });
    expect(await ids({ day: "2026-01-09", days: 1 })).toEqual([]);
  });

  test("a gap shorter than one booking is not a free time", async () => {
    const { add, ids } = setup();
    add("gap", { free: [{ start: berlin(8, 9), end: berlin(8, 9) + 59 * 60_000 }] });
    expect(await ids()).toEqual([]);
  });

  test("hours go by the clock at each calendar", async () => {
    const { add, search } = setup();
    const allWeek = [{ start: berlin(6, 0), end: berlin(14, 0) }];
    add("berlin", { free: allWeek });
    add("tokyo", { free: allWeek, zone: "Asia/Tokyo", north: 0.01 });
    const { hits } = await search({ day: "2026-01-09", days: 1, from: "10:00", to: "11:00" });
    expect(hits.map((h) => h.slots[0]?.start)).toEqual([berlin(9, 10), Date.UTC(2026, 0, 9, 1)]);
  });

  test("hours past midnight run into the next day", async () => {
    const { add, search } = setup();
    add("bar", { free: [{ start: berlin(8, 20), end: berlin(9, 3) }] });
    const { hits } = await search({ day: "2026-01-08", days: 1, from: "22:00", to: "02:00" });
    expect(hits[0]?.slots.map((s) => s.start)).toEqual([22, 23, 24, 25].map((h) => berlin(8, h)));
  });

  test("the night the clocks go forward, when the hours of two days overlap, each time is there once", async () => {
    const { add, search } = setup();
    // New York skips from 2:00 to 3:00, so the hours until 2:45 end at 3:45, after the next ones began.
    const three = Date.UTC(2026, 2, 8, 7);
    add("early", { zone: "America/New_York", minutes: 15, free: [{ start: three, end: three + 0.75 * HOUR }] });
    const { hits } = await search({ day: "2026-03-07", days: 2, from: "03:00", to: "02:45" });
    expect(hits[0]?.slots.map((s) => s.start)).toEqual([three, three + 0.25 * HOUR, three + 0.5 * HOUR]);
  });

  test("during opening hours it offers the calendar's own starts, not ones counted from this second", async () => {
    const { add, search } = setup();
    add("open now", { free: [{ start: berlin(7, 9), end: berlin(7, 13) }] });
    const { hits } = await search({ days: 1 });
    expect(hits[0]?.slots.map((s) => s.start)).toEqual([berlin(7, 11), berlin(7, 12)]);
  });

  test("names the first few times and counts the rest", async () => {
    const { add, search } = setup();
    add("open", { free: [{ start: berlin(8, 8), end: berlin(8, 18) }] });
    const { hits } = await search();
    expect(hits[0]?.slots).toHaveLength(SLOTS_PER_RESULT);
    expect(hits[0]?.moreSlots).toBe(10 - SLOTS_PER_RESULT);
  });

  test("at a place for eight people, only while there is room for eight, at one table or several", async () => {
    const { add, registry, free, search } = setup();
    const [nine, eleven] = [berlin(8, 9), berlin(8, 11)];
    add("cafe", { kind: "food/restaurant-table", free: [{ start: nine, end: eleven }] });
    const table = (id: string, people: number, x: number) => ({ id, name: id, people, priceCents: people * 100, shape: "rect" as const, x, y: 0, width: 1, height: 1, turn: 0 });
    const items = [table("eight", 8, 0), table("six", 6, 2), table("two", 2, 4), table("two more", 2, 6)];
    registry.updateOwned("cafe", OWNER, { floor: { width: 20, height: 20, marks: [], items, turnoverMinutes: 0, revision: 1 } });
    for (const { id } of items) free.set(id, [{ start: nine, end: eleven }]);
    const found = async (people: number) => (await search({ people })).hits.map((h) => ({ from: h.priceCents, at: h.slots.map((s) => [s.start, s.spots?.kind === "together" ? s.spots.spots.map((t) => t.id) : s.spots?.free]) }));
    expect(await found(8)).toEqual([{ from: 800, at: [[nine, 1], [nine + HOUR, 1]] }]);
    // The table for eight goes at nine: six and two do together, and at ten it is still there.
    free.set("eight", [{ start: nine + HOUR, end: eleven }]);
    expect(await found(8)).toEqual([{ from: 800, at: [[nine, ["six", "two"]], [nine + HOUR, 1]] }]);
    // One booking takes two of these four, so with the six gone as well nobody is sent there for eight.
    free.set("six", []);
    expect(await found(8)).toEqual([{ from: 800, at: [[nine + HOUR, 1]] }]);
    expect(await found(15)).toEqual([]);
  });

  test("says when the owner answers each request", async () => {
    const { add, search } = setup();
    add("asks", { mode: "request" });
    expect((await search()).hits[0]?.takesRequests).toBe(true);
  });
});

describe("how much one search does", () => {
  test("stops once the list is full and says how many lie farther away", async () => {
    const { add, search, asked } = setup();
    for (let i = 0; i < 70; i += 1) add(`c${i}`, { north: i * 0.001 });
    const found = await search();
    expect(found.hits.map((h) => h.id)).toEqual(Array.from({ length: MAX_RESULTS }, (_, i) => `c${i}`));
    expect(found.farther).toBe(50);
    expect(asked).toHaveLength(1);
  });

  test("looks past full calendars to the next free one, but never at more than its limit", async () => {
    const { add, search, asked } = setup();
    for (let i = 0; i < MAX_LOOKED_AT + 10; i += 1) add(`c${i}`, { north: i * 0.0005, free: i === 120 || i === MAX_LOOKED_AT + 5 ? undefined : [] });
    const found = await search();
    expect(found.hits.map((h) => h.id)).toEqual(["c120"]);
    expect(found.farther).toBe(10);
    expect(asked.reduce((n, q) => n + q.resourceIds.length, 0)).toBe(MAX_LOOKED_AT);
    expect(Math.max(...asked.map((q) => q.end - q.start))).toBeLessThan(90 * DAY);
  });

  test("refuses unreadable and oversized questions before anything is read", async () => {
    const { dt, registry, asked, add } = setup();
    add("court");
    const bad: unknown[] = [
      null,
      "Cologne",
      {},
      { ...EVERYTHING, lat: 91 },
      { ...EVERYTHING, lon: Number.NaN },
      { ...EVERYTHING, lat: "50" },
      { ...EVERYTHING, km: 0 },
      { ...EVERYTHING, km: -5 },
      { ...EVERYTHING, km: 40_000 },
      { ...EVERYTHING, km: Number.POSITIVE_INFINITY },
      { ...EVERYTHING, kind: "constructor" },
      { ...EVERYTHING, maxPriceCents: -1 },
      { ...EVERYTHING, maxPriceCents: 10.5 },
      { ...EVERYTHING, days: 0 },
      { ...EVERYTHING, days: 8 },
      { ...EVERYTHING, days: 1.5 },
      { ...EVERYTHING, day: "2026-02-30" },
      { ...EVERYTHING, day: "tomorrow" },
      { ...EVERYTHING, day: "2025-12-01" },
      { ...EVERYTHING, day: "2999-01-01" },
      { ...EVERYTHING, from: "9:00" },
      { ...EVERYTHING, from: "24:00" },
      { ...EVERYTHING, to: "25:00" },
      { ...EVERYTHING, from: "10:00", to: "10:00" },
      { ...EVERYTHING, extra: 1 },
    ];
    for (const input of bad) {
      const answer = await searchCalendars({ dt, registry, now: () => NOW }, input);
      expect({ input, ok: answer.ok }).toEqual({ input, ok: false });
      if (!answer.ok) expect(answer.error.length).toBeGreaterThan(10);
    }
    expect(asked).toEqual([]);
  });

  test("when deltat cannot be read it says so, never that nothing is free", async () => {
    const { add, state, dt, registry } = setup();
    add("court");
    state.down = true;
    const logged = spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await searchCalendars({ dt, registry, now: () => NOW }, EVERYTHING)).toMatchObject({ ok: false });
    } finally {
      logged.mockRestore();
    }
  });
});

describe("slots", () => {
  test("fall on the same starts whenever in the day free time is read", () => {
    const opening = { start: berlin(7, 9), end: berlin(7, 17) };
    const readAt = (now: number) => sliceIntoSlots([{ start: Math.max(opening.start, slotReadStart(now)), end: opening.end }], HOUR / 2, now);
    expect(readAt(NOW)[0]).toEqual({ start: berlin(7, 10) + HOUR / 2, end: berlin(7, 11) });
    expect(readAt(NOW + HOUR)).toEqual(readAt(NOW).slice(2));
  });
});
