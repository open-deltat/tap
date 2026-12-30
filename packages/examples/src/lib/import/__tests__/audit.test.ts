import { describe, expect, test } from "bun:test";
import { notPlaced, stillFree } from "../audit";
import type { SourceEntry } from "../source";

const HOUR = 3_600_000;
const entry = (start: number, end: number, more: Partial<SourceEntry> = {}): SourceEntry => ({
  uid: `${start}`, start: start * HOUR, end: end * HOUR, wholeDay: false, title: null, name: null, email: null, phone: null, people: null, series: false, unconfirmed: false, labels: {}, ...more,
});
const span = (start: number, end: number) => ({ start: start * HOUR, end: end * HOUR });
const free = (entries: SourceEntry[], taken: ReturnType<typeof span>[], more: { capacity?: number; turnover?: number; places?: number } = {}) =>
  stillFree({ entries, taken, capacity: more.capacity ?? 1, turnover: more.turnover ?? 0, placesOf: () => more.places ?? 1 });

describe("what is still free although the old calendar has something there", () => {
  test("is nothing where each entry has its booking, also where two share one", () => {
    expect(free([entry(1, 2), entry(3, 4)], [span(1, 2), span(3, 4)])).toEqual([]);
    expect(free([entry(1, 3), entry(2, 4, { uid: "b" })], [span(1, 3), span(3, 4)])).toEqual([]);
  });

  test("is the entry without a booking, and the one whose booking ends too early", () => {
    const [here, lost] = [entry(1, 2), entry(3, 5)];
    expect(free([here, lost], [span(1, 2)])).toEqual([lost]);
    expect(free([here, lost], [span(1, 2), span(3, 4)])).toEqual([lost]);
  });

  test("counts places: two groups at once need two, a whole day needs all", () => {
    const groups = [entry(1, 2), entry(1, 2, { uid: "b" })];
    expect(free(groups, [span(1, 2)], { capacity: 3 })).toHaveLength(2);
    expect(free(groups, [span(1, 2), span(1, 2)], { capacity: 3 })).toEqual([]);
    expect(free([entry(0, 24, { wholeDay: true })], [span(0, 24)], { capacity: 2 })).toHaveLength(1);
    expect(free([entry(0, 24, { wholeDay: true })], [span(0, 24), span(0, 24)], { capacity: 2 })).toEqual([]);
  });

  test("is not a gap too short to book, because deltat keeps time free after each booking", () => {
    expect(free([entry(1, 3)], [span(1, 2.75)], { turnover: HOUR / 4 })).toEqual([]);
  });
});

test("an entry that is on no calendar is found, by what it is and not by which object it is", () => {
  const [a, b] = [entry(1, 2), entry(3, 4)];
  expect(notPlaced([a, b], [{ ...a }])).toEqual([b]);
});
