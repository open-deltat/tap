import { describe, expect, test } from "bun:test";
import type { SearchHit } from "@open-deltat/examples/lib/calendar-search";
import type { PageSearch } from "@open-deltat/examples/lib/search-day";
import { rowsOf } from "./answer";
import { dayOf, firstFree, freeIn, hrefOf, stretches, waitOf, type Row } from "./rows";

const HOUR = 3_600_000;
/** Saturday 10 January 2026, midnight in Berlin. */
const SAT = Date.UTC(2026, 0, 9, 23);
const slot = (hour: number, minutes = 60) => ({ start: SAT + hour * HOUR, end: SAT + hour * HOUR + minutes * 60_000 });

const court = (change: Partial<SearchHit> = {}): SearchHit => ({
  id: "court1", name: "Court 1", place: "Test club", kind: "sport/tennis-court", km: 2, timezone: "Europe/Berlin", slotMinutes: 60, priceCents: 2_400, pricesDiffer: false,
  currency: "EUR", takesRequests: false, slots: [{ ...slot(9), spots: null, needsApproval: false }], moreSlots: 3, times: [slot(9), slot(14), slot(15), slot(33)], ...change,
});
const page = (hits: SearchHit[], examples: PageSearch["examples"] = []): PageSearch => ({ real: { hits, farther: 0, elsewhere: [] }, examples });
const only = (rows: Row[]): Row => {
  const [row] = rows;
  if (!row) throw new Error("no row");
  return row;
};
const AFTERNOON = { from: 12 * 60, to: 18 * 60 };

describe("a place in the results", () => {
  const row = only(rowsOf(page([court()]), null, "Asia/Tokyo"));

  test("has its days and minutes by its own clock, not the visitor's", () => {
    expect(row.days.map((d) => [d.key, d.label, d.times.map((t) => t.minute)])).toEqual([
      ["2026-01-10", "Sat 10 Jan", [540, 840, 900]],
      ["2026-01-11", "Sun 11 Jan", [540]],
    ]);
  });

  test("opens on the first time inside the hours, which move as the hours are dragged", () => {
    expect(firstFree(row, AFTERNOON)?.time.minute).toBe(840);
    expect(firstFree(row, { from: 870, to: 960 })?.time.minute).toBe(900);
    // An hour does not fit into the last half of one.
    expect(firstFree(row, { from: 900, to: 930 })).toBeNull();
    expect(dayOf(row, { from: 900, to: 930 })?.key).toBe("2026-01-10");
  });

  test("a calendar opens on the day, a place with tables at the time and for the party", () => {
    const free = firstFree(row, AFTERNOON);
    if (!free) throw new Error("nothing free");
    expect(hrefOf(row, free)).toBe("/b/court1?day=2026-01-10");
    const tables = only(rowsOf(page([court({ slots: [{ ...slot(14), spots: { kind: "each", free: 1, first: [] }, needsApproval: false }] })]), 4, "Asia/Tokyo"));
    expect(hrefOf(tables, free)).toBe(`/b/court1?people=4&at=${slot(14).start}`);
  });

  test("touching times are one stretch of its lane", () => {
    const [day] = row.days;
    expect(day && stretches(day.times, row.minutes)).toEqual([{ from: 540, to: 600 }, { from: 840, to: 960 }]);
    expect(day && freeIn(row, day, AFTERNOON)).toHaveLength(2);
  });

  test("says whether its owner confirms every time, or only what starts soon", () => {
    const asks = (change: Partial<SearchHit>) => only(rowsOf(page([court(change)]), null, "UTC")).asks;
    const soon = { ...slot(9), spots: null, needsApproval: true };
    expect(asks({ takesRequests: true, slots: [soon] })).toBe("every");
    expect(asks({ slots: [soon, { ...slot(14), spots: null, needsApproval: false }] })).toBe("soon");
    expect(asks({})).toBe("none");
  });

  test("nearest first", () => {
    expect(rowsOf(page([court({ id: "far", km: 9 }), court({ id: "near", km: 0.4 })]), null, "UTC").map((r) => r.key)).toEqual(["near", "far"]);
  });
});

describe("an example in the results", () => {
  const row = only(rowsOf(page([], [{ id: "cinema", name: "Cineplex", kind: "culture/cinema-seat", slotMinutes: 150, priceCents: 1_500, currency: "USD", times: [{ ...slot(18, 150), on: "s1" }] }]), 2, "Europe/Berlin"));

  test("is marked as one, claims no place and no distance, and opens its own demo at that time", () => {
    expect(row).toMatchObject({ source: { kind: "example" }, place: null, km: null });
    const free = firstFree(row, { from: 0, to: 1_440 });
    expect(free && hrefOf(row, free)).toBe(`/demos/cinema?at=${slot(18).start}&on=s1`);
  });

  test("nothing real is ever marked as one", () => {
    expect(rowsOf(page([court()]), null, "UTC").map((r) => r.source.kind)).toEqual(["here"]);
  });
});

test("a wait is said in the largest units that are true", () => {
  expect([0, 30_000, 59 * 60_000, 2 * HOUR, 2 * HOUR + 14 * 60_000, 48 * HOUR, 65 * HOUR].map(waitOf)).toEqual(["0 min", "1 min", "59 min", "2 h", "2 h 14 min", "2 days", "2 days 17 h"]);
});
