import { describe, expect, test } from "bun:test";
import { readAsked, withAsked } from "../asked";

const NOTHING = { at: null, until: null, on: null, people: null, minutes: null };
const read = (search: string) => readAsked(Object.fromEntries(new URLSearchParams(search)));

describe("what is picked on an example, in its address", () => {
  test("comes back as it was written", () => {
    const picked = { at: 200, until: 300, on: "screen2", people: 4, minutes: 90 };
    expect(read(withAsked("", picked))).toEqual(picked);
  });

  test("leaves no trace where nothing was picked, or no longer is", () => {
    expect(withAsked("", {})).toBe("");
    expect(withAsked("?at=200&people=4", { people: 5 })).toBe("?people=5");
  });

  test("keeps what others put there", () => {
    expect(withAsked("?utm_source=mail&at=100", { at: 200 })).toBe("?utm_source=mail&at=200");
  });

  test("a made-up address asks for nothing", () => {
    expect(readAsked({})).toEqual(NOTHING);
    for (const made of ["", "soon", "-5", "0", "1.5", "1e400", "8640000000000000", ["200", "300"]]) {
      expect(readAsked({ at: made, until: made, people: made, minutes: made })).toEqual(NOTHING);
    }
  });
});
