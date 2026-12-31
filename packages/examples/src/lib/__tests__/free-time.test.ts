import { describe, expect, test } from "bun:test";
import { asIfReleased, roomForTurnover } from "../free-time";

const MIN = 60_000;
const at = (hour: number, minute = 0) => (hour * 60 + minute) * MIN;
const span = (from: number, to: number) => ({ start: from, end: to });
const one = { id: "c", capacity: 1, bufferAfter: 15 * MIN };

describe("free time as if a hold were gone", () => {
  const hours = [span(at(9), at(17))];
  const released = (free: ReturnType<typeof span>[], ...holds: ReturnType<typeof span>[]) => asIfReleased(free, holds, 15 * MIN, hours);

  test("a hold in the middle of the day leaves no gap, nor do two in a row", () => {
    expect(released([span(at(9), at(10)), span(at(11, 15), at(17))], span(at(10), at(11)))).toEqual(hours);
    expect(released([span(at(9), at(10)), span(at(12, 30), at(17))], span(at(10), at(11)), span(at(11, 15), at(12, 15)))).toEqual(hours);
  });

  test("a turnover that runs into closing time was open until then", () => {
    expect(released([span(at(9), at(15, 50))], span(at(15, 50), at(16, 50)))).toEqual(hours);
    expect(released([span(at(9), at(16))], span(at(16), at(17)))).toEqual(hours);
  });

  test("the turnover was not open where a booking or a closed time follows", () => {
    // Taken or closed from 11:15 to 12, or from 11:05.
    expect(released([span(at(9), at(10)), span(at(12), at(17))], span(at(10), at(11)))).toEqual([span(at(9), at(11)), span(at(12), at(17))]);
  });
});

describe("free time with room for the turnover", () => {
  test("it ends a turnover before the next booking", () => {
    // deltat's own answer with 10 to 11 booked: 9 to 10, and from 11:15 on.
    const free = [span(at(9), at(10)), span(at(11, 15), at(17))];
    expect(roomForTurnover(free, [span(at(10), at(11))], one)).toEqual([span(at(9), at(9, 45)), span(at(11, 15), at(17))]);
  });

  test("the last booking of the day may turn over after closing", () => {
    expect(roomForTurnover([span(at(9), at(17))], [], one)).toEqual([span(at(9), at(17))]);
  });

  test("a booking after closing, left there when the hours were shortened, still needs its distance", () => {
    expect(roomForTurnover([span(at(9), at(17))], [span(at(17, 5), at(18))], one)).toEqual([span(at(9), at(16, 50))]);
    expect(roomForTurnover([span(at(9), at(17))], [span(at(17, 15), at(18))], one)).toEqual([span(at(9), at(17))]);
  });

  test("a gap shorter than the turnover is no gap", () => {
    expect(roomForTurnover([span(at(9), at(9, 10))], [span(at(9, 10), at(10))], one)).toEqual([]);
  });

  test("with room for two, only a time when both are taken stands in the way", () => {
    const two = { ...one, capacity: 2 };
    const free = [span(at(9), at(12))];
    expect(roomForTurnover(free, [span(at(12), at(13))], two)).toEqual(free);
    expect(roomForTurnover(free, [span(at(12), at(13)), span(at(12, 10), at(13))], two)).toEqual([span(at(9), at(11, 55))]);
    // The first is over and turned round exactly when the second begins.
    expect(roomForTurnover(free, [span(at(12), at(12, 5)), span(at(12, 20), at(13))], two)).toEqual(free);
  });
});
