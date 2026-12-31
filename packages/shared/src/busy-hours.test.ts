import { describe, expect, test } from "bun:test";
import { busyDay, chance, restaurantDemand, type Weekday } from "./busy-hours";

const TABLES = Array.from({ length: 200 }, (_, i) => `T${i}`);
const WEEK: readonly Weekday[] = [0, 1, 2, 3, 4, 5, 6];
const EVENING = { demand: restaurantDemand, opens: 11, closes: 22, every: 30, takes: 120, key: "a" };

/** The share of tables nobody else can have at `hour`. */
const takenAt = (hour: number, weekday: Weekday) =>
  busyDay(TABLES, { ...EVENING, weekday }).filter((s) => s.hour <= hour && hour < s.hour + 2).length / TABLES.length;

describe("busy hours", () => {
  test("seven in the evening is full on every day of the week", () => {
    expect(WEEK.map((day) => takenAt(19, day))).toEqual(WEEK.map(() => 1));
  });

  test("the afternoon is quiet, and lunch is in between", () => {
    for (const day of WEEK) {
      expect(takenAt(15.5, day)).toBeLessThan(0.45);
      expect(takenAt(13, day)).toBeGreaterThan(takenAt(16, day));
      expect(takenAt(13, day)).toBeLessThan(0.9);
    }
  });

  test("a Friday is full for longer than a Monday", () => {
    expect(takenAt(18, 5)).toBe(1);
    expect(takenAt(18, 1)).toBeLessThan(1);
  });

  test("no table is given twice, and everybody leaves before it closes", () => {
    for (const table of TABLES) {
      const hours = busyDay([table], { ...EVENING, weekday: 5 }).map((s) => s.hour);
      expect(hours.every((hour, i) => i === 0 || hour >= (hours[i - 1] ?? 0) + 2)).toBe(true);
      expect(Math.max(...hours)).toBeLessThanOrEqual(20);
    }
  });

  test("the same day comes out the same, and another day does not", () => {
    const day = (key: string) => busyDay(TABLES, { ...EVENING, key });
    expect(day("a")).toEqual(day("a"));
    expect(day("a")).not.toEqual(day("b"));
  });

  test("chances are spread evenly", () => {
    const drawn = Array.from({ length: 4000 }, (_, i) => chance(`T${i % 20} ${i}`));
    for (const tenth of Array.from({ length: 10 }, (_, i) => i / 10)) {
      const share = drawn.filter((c) => c >= tenth && c < tenth + 0.1).length / drawn.length;
      expect(share).toBeGreaterThan(0.07);
      expect(share).toBeLessThan(0.13);
    }
  });
});
