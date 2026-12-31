import { describe, expect, test } from "bun:test";
import { askedOrFirst, readAskedTime } from "../asked-time";

const slots = [{ start: 100 }, { start: 200 }];

describe("an example opened from the search", () => {
  test("opens at the time and in the room of the link", () => {
    const asked = readAskedTime({ at: "200", on: "screen2" });
    expect(asked).toEqual({ at: 200, on: "screen2" });
    expect(askedOrFirst(slots, asked)).toEqual({ start: 200 });
  });

  test("opens at its first time where none was asked for, or that one is gone", () => {
    expect(askedOrFirst(slots, null)).toEqual({ start: 100 });
    expect(askedOrFirst(slots, readAskedTime({ at: "150" }))).toEqual({ start: 100 });
    expect(askedOrFirst([], readAskedTime({ at: "200" }))).toBeNull();
  });

  test("a made-up address asks for nothing", () => {
    for (const at of [undefined, "", "soon", "-5", "1.5", "1e400", "8640000000000000", ["200", "300"]]) {
      expect(readAskedTime({ at, on: "screen2" })).toBeNull();
    }
  });
});
