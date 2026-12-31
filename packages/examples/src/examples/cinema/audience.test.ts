import { describe, expect, test } from "bun:test";
import { demandAt, takenSeats } from "./audience";
import { SCREENS, SEAT_NUMBERS, SEAT_ROWS } from "./structure";

const seats = SEAT_ROWS.length * SEAT_NUMBERS.length;
const takenAt = (hour: number, weekday: 0 | 1 | 2 | 3 | 4 | 5 | 6) => takenSeats(SEAT_ROWS, SEAT_NUMBERS, demandAt(hour, weekday), `day ${hour}`);

describe("the cinema's other guests", () => {
  test("leave the afternoon quiet and sell out the best evening show, on every day of the week", () => {
    for (const weekday of [0, 1, 2, 3, 4, 5, 6] as const) {
      expect(takenAt(12, weekday).length).toBeLessThan(seats / 2);
      expect(takenAt(18, weekday)).toHaveLength(seats);
    }
  });

  test("leave every screen a show with free seats", () => {
    for (const { firstShow } of SCREENS) {
      const taken = [firstShow, firstShow + 4].map((hour) => takenAt(hour, 5).length);
      expect(Math.min(...taken)).toBeLessThan(seats);
    }
  });

  test("take each seat once, and the same ones every time", () => {
    const taken = takenSeats(SEAT_ROWS, SEAT_NUMBERS, 0.5, "Tuesday 16");
    expect(new Set(taken).size).toBe(seats / 2);
    expect(takenSeats(SEAT_ROWS, SEAT_NUMBERS, 0.5, "Tuesday 16")).toEqual(taken);
  });
});
