import { describe, expect, test } from "bun:test";
import { SEAT_TOTAL, SECTIONS } from "../bowl";
import { crowdIn } from "../crowd";

/** Two weeks of shows, so that no single lucky day decides. */
const DAYS = Array.from({ length: 14 }, (_, i) => i + 1);
const crowdAt = (day: number, hour: number) => {
  const start = new Date(2027, 0, day, hour).getTime();
  return SECTIONS.map((section) => ({ section, sold: crowdIn(section, start).length }));
};
const share = (crowd: ReturnType<typeof crowdAt>) => crowd.reduce((n, c) => n + c.sold, 0) / crowd.reduce((n, c) => n + c.section.capacity, 0);

describe("the crowd", () => {
  test("the evening is mostly sold, with a few stands full and seats left in the others", () => {
    for (const day of DAYS) {
      const evening = crowdAt(day, 19);
      expect(share(evening)).toBeGreaterThan(0.8);
      expect(share(evening)).toBeLessThan(0.9);
      const full = evening.filter((c) => !c.section.isBox && c.sold === c.section.capacity).length;
      expect(full).toBeGreaterThanOrEqual(2);
      expect(full).toBeLessThanOrEqual(SECTIONS.length / 4);
    }
  });

  test("the early show is about a third sold, and no stand is full", () => {
    for (const day of DAYS) {
      const early = crowdAt(day, 13);
      expect(share(early)).toBeGreaterThan(0.28);
      expect(share(early)).toBeLessThan(0.38);
      expect(early.some((c) => !c.section.isBox && c.sold === c.section.capacity)).toBe(false);
    }
  });

  test("the stands beside the pitch are fuller than the ones behind the goals", () => {
    const evening = DAYS.flatMap((day) => crowdAt(day, 19)).filter((c) => !c.section.isBox);
    const beside = ({ section }: (typeof evening)[number]) => Math.abs(Math.sin((section.from + section.to) / 2));
    expect(share(evening.filter((c) => beside(c) > 0.9))).toBeGreaterThan(share(evening.filter((c) => beside(c) < 0.5)) + 0.05);
  });

  test("most boxes are taken in the evening, and hardly ever all of them", () => {
    const boxes = DAYS.map((day) => crowdAt(day, 19).filter((c) => c.section.isBox));
    expect(share(boxes.flat())).toBeGreaterThan(0.5);
    expect(boxes.filter((b) => share(b) < 1).length).toBeGreaterThanOrEqual(12);
  });

  test("the same show has the same crowd, every seat once, and another show another one", () => {
    const start = new Date(2027, 0, 1, 19).getTime();
    const all = (at: number) => SECTIONS.map((section) => crowdIn(section, at));
    expect(all(start)).toEqual(all(start));
    expect(all(start)).not.toEqual(all(start + 86_400_000));
    const seats = all(start).flatMap((cells, i) => cells.map((cell) => SECTIONS[i].firstSeat + cell));
    expect(new Set(seats).size).toBe(seats.length);
    expect(Math.max(...seats.slice(-1))).toBeLessThan(SEAT_TOTAL);
  });
});
