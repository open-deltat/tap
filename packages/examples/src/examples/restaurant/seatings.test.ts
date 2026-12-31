import { describe, expect, test } from "bun:test";
import type { AvailabilitySlot } from "../../lib/schemas";
import type { Service, Table } from "./read";
import { busynessOf, hasRoom, isOnlyHeld, largestGroup, openNear, placeFor, seatingsOf, stoolsFreeAt } from "./seatings";

const HOUR = 3_600_000;
const table = (id: string, maxGuests: number): Table => ({ id, name: id, section: "Room", maxGuests, capacity: 1, bufferMinutes: 30 });
const TABLES = [table("eight", 8), table("two", 2)];
const BAR = { id: "bar", name: "Bar", capacity: 3, bufferMinutes: 30 };
const open = { start: 11 * HOUR, end: 14 * HOUR };
const from = (start: number, end: number, places = 1) => ({ start: start * HOUR, end: end * HOUR, places });

const free = (times: Record<string, AvailabilitySlot[]>): Service["tables"] => Object.fromEntries(Object.entries(times).map(([id, spans]) => [id, { free: spans, unlessHeld: [] }]));
const nobody = { booked: [], held: [] };

describe("seatings", () => {
  test("begin every half hour, and the last one ends when the restaurant closes", () => {
    const seatings = seatingsOf([open], TABLES, null, { tables: free({ eight: [open], two: [open] }), bar: nobody });
    expect(seatings.map((s) => s.start / HOUR)).toEqual([11, 11.5, 12, 12.5]);
    expect(seatings.at(-1)?.end).toBe(open.end);
    expect(seatingsOf([{ start: 0, end: HOUR }], TABLES, null, { tables: {}, bar: nobody })).toEqual([]);
  });

  test("a table counts only if it is free for all of the seating, and the smallest comes first", () => {
    const seatings = seatingsOf([open], TABLES, null, { tables: free({ eight: [open], two: [{ start: 12 * HOUR, end: open.end }] }), bar: nobody });
    expect(seatings.map((s) => s.free.map((t) => t.id))).toEqual([["eight"], ["eight"], ["two", "eight"], ["two", "eight"]]);
    expect(seatings.map((s) => s.taken)).toEqual([0.5, 0.5, 0, 0]);
    expect(busynessOf(seatings)).toBe(0.25);
    expect(busynessOf([])).toBe(0);
  });

  test("what somebody else is booking right now is neither free nor taken", () => {
    const [seating] = seatingsOf([open], TABLES, BAR, {
      tables: { eight: { free: [], unlessHeld: [open] }, two: { free: [], unlessHeld: [] } },
      bar: { booked: [from(11, 12.5)], held: [from(11, 12.5)] },
    });
    expect([seating.free, seating.held.map((t) => t.id)]).toEqual([[], ["eight"]]);
    expect([seating.stools, seating.stoolsHeld]).toEqual([1, 1]);
    // One still sits at the bar, two may in a moment, eight may at the table, and nine never.
    expect([1, 2, 8, 9].map((guests) => [hasRoom(seating, guests), isOnlyHeld(seating, guests)])).toEqual([[true, false], [false, true], [false, true], [false, false]]);
  });

  test("the closest time offered has room and has not begun", () => {
    const seatings = seatingsOf([open], TABLES, null, { tables: free({ eight: [{ start: 12 * HOUR, end: open.end }], two: [open] }), bar: nobody });
    expect(openNear(seatings, 4, 11 * HOUR, 0)[0]?.start).toBe(12 * HOUR);
    expect(openNear(seatings, 2, 11 * HOUR, 11 * HOUR)[0]?.start).toBe(11.5 * HOUR);
    // Nine need both tables, and eleven do not fit at all.
    expect(openNear(seatings, 9, 11 * HOUR, 0)[0]?.start).toBe(12 * HOUR);
    expect(openNear(seatings, 11, 11 * HOUR, 0)).toEqual([]);
  });

  describe("where guests sit", () => {
    const all = [table("two", 2), table("four", 4), table("six", 6), table("eight", 8)];
    const sit = (guests: number, stools = 0, most = 12) => {
      const place = placeFor(guests, { free: all, stools }, most);
      return place?.kind === "tables" ? place.tables.map((t) => t.id) : (place?.kind ?? null);
    };

    test("the smallest table that is large enough, then several together, and the bar last", () => {
      expect([1, 3, 8].map((guests) => sit(guests, 10))).toEqual([["two"], ["four"], ["eight"]]);
      expect(sit(12, 12)).toEqual(["eight", "four"]);
      expect([sit(21, 21), sit(21, 20)]).toEqual(["bar", null]);
    });

    test("never at more tables than the owner allows", () => {
      expect([sit(8, 0, 1), sit(9, 0, 1)]).toEqual([["eight"], null]);
      expect([largestGroup(all, 1), largestGroup(all, 2), largestGroup(all, 12)]).toEqual([8, 14, 20]);
    });
  });

  test("a full dining room still has room for as many as fit at the bar", () => {
    const [seating] = seatingsOf([open], TABLES, BAR, { tables: free({ eight: [], two: [] }), bar: nobody });
    expect([hasRoom(seating, 3), hasRoom(seating, 4)]).toEqual([true, false]);
  });

  test("two guests who come one after the other need one seat at the bar, and each seat is reset", () => {
    const evening = from(18, 19.5);
    expect(stoolsFreeAt(evening, BAR, [])).toBe(3);
    expect(stoolsFreeAt(evening, BAR, [from(17, 18), from(18.5, 20)])).toBe(2);
    expect(stoolsFreeAt(evening, BAR, [from(17, 18), from(18.25, 20)])).toBe(1);
    expect(stoolsFreeAt(evening, BAR, [from(19.5, 21)])).toBe(2);
    expect(stoolsFreeAt(evening, BAR, [from(16, 17.5), from(20, 21)])).toBe(3);
    expect(stoolsFreeAt(evening, BAR, [from(18, 19.5, 2)])).toBe(1);
  });
});
