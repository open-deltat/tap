import { expect, test } from "bun:test";
import { changesBetween, newsOf } from "../live-news";

const news = (...by: [string, number][]) => newsOf(new Map(by), (key) => key.toUpperCase());

test("only what was there before and is different now has changed", () => {
  const before = new Map([["d4", 1], ["bar", 6], ["p1", 0], ["gone", 1]]);
  const after = new Map([["d4", 0], ["bar", 6], ["p1", 1], ["new", 1]]);
  expect([...changesBetween(before, after)]).toEqual([["d4", -1], ["p1", 1]]);
  expect(changesBetween(after, after).size).toBe(0);
});

test("the news is one short line, and what was taken comes first", () => {
  expect(news(["d4", -1])).toBe("Just taken: D4");
  expect(news(["d4", 1], ["p1", 1])).toBe("Free again: D4 and P1");
  expect(news(["d4", 1], ["p1", -1])).toBe("Just taken: P1");
  expect(news(["d1", -1], ["d2", -1], ["d3", -1])).toBe("Just taken: D1 and 2 more");
  expect(news()).toBeNull();
});

test("what somebody only holds is being booked, not taken", () => {
  const heldD4 = (...by: [string, number][]) => newsOf(new Map(by), (key) => key.toUpperCase(), (key) => key === "d4");
  expect(heldD4(["d4", -1])).toBe("Somebody is booking D4");
  expect(heldD4(["d4", -1], ["p1", -1])).toBe("Just taken: P1");
});
