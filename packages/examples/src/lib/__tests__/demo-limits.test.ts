import { describe, expect, test } from "bun:test";
import { createDemoBudget, DEMO_LIMITS, DemoSeats, DemoSlots, readDemo } from "../demo-limits";

const MINUTE = 60_000;
const DAY = 86_400_000;
const start = Math.ceil(Date.now() / DAY) * DAY + 9 * 60 * MINUTE;
const slot = (over: { start?: number; end?: number; label?: string } = {}) => ({ resourceId: "table-1", start, end: start + 60 * MINUTE, ...over });

describe("what one demo booking may be", () => {
  test("a normal booking passes", () => {
    expect(readDemo(DemoSlots, [slot({ label: "Dinner" })])).toEqual([slot({ label: "Dinner" })]);
  });

  test.each([
    ["a millisecond", [slot({ end: start + 1 })]],
    ["under five minutes", [slot({ end: start + 4 * MINUTE })]],
    ["longer than anybody stays", [slot({ end: start + (DEMO_LIMITS.longestDays + 1) * DAY })]],
    ["years ahead", [slot({ start: start + 900 * DAY, end: start + 900 * DAY + 60 * MINUTE })]],
    ["long ago", [slot({ start: start - 30 * DAY, end: start - 30 * DAY + 60 * MINUTE })]],
    ["a label as long as a page", [slot({ label: "x".repeat(DEMO_LIMITS.labelLength + 1) })]],
    ["more than a group", Array.from({ length: DEMO_LIMITS.together + 1 }, () => slot())],
    ["nothing", []],
    ["not a list", "table-1"],
  ])("%s is refused", (_, input) => {
    expect(() => readDemo(DemoSlots, input)).toThrow();
  });

  test("held seats follow the same rules", () => {
    const seats = (count: number) => ({ seatIds: Array.from({ length: count }, (_, i) => `seat-${i}`), start, end: start + 120 * MINUTE });
    expect(readDemo(DemoSeats, seats(4)).seatIds).toHaveLength(4);
    expect(() => readDemo(DemoSeats, seats(DEMO_LIMITS.together + 1))).toThrow(`Book at most ${DEMO_LIMITS.together} at once.`);
  });
});

describe("how many", () => {
  test("a visitor has a budget, and it comes back", () => {
    let now = 0;
    const spend = createDemoBudget(() => now);
    for (let i = 0; i < DEMO_LIMITS.perVisitor; i += DEMO_LIMITS.together) spend("a", DEMO_LIMITS.together);
    expect(() => spend("a", 1)).toThrow("ten minutes");
    expect(() => spend("b", 1)).not.toThrow();
    now += 10 * MINUTE;
    expect(() => spend("a", 1)).not.toThrow();
  });

  test("all visitors together have one too", () => {
    const spend = createDemoBudget(() => 0);
    const visitors = DEMO_LIMITS.everybody / DEMO_LIMITS.perVisitor;
    for (let v = 0; v < visitors; v++) spend(`v${v}`, DEMO_LIMITS.perVisitor);
    expect(() => spend("one more", 1)).toThrow("very busy");
  });
});
