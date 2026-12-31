import { describe, expect, test } from "bun:test";
import { restaurantPlan, screenPlan } from "../example-plans";
import { toFloorPlanInput } from "../floor-plan-mcp";
import { largestParty, tablesFor } from "../party";
import { MAX_FLOOR_ITEMS, checkFloorPlan, matchItems, overlap, readFloorPlan, type FloorBox, type FloorItem, type FloorPlan } from "../floor-plan";
import { openBookableRegistry } from "../public-bookables";
import { OWNER, tmpPath } from "./meeting-fixtures";

const box = (x: number, y: number, width: number, height: number, turn = 0): FloorBox => ({ shape: "rect", x, y, width, height, turn });
const table = (name: string, x: number, y: number, more: object = {}) => ({ name, x, y, width: 2, height: 2, ...more });
const plan = (items: object[], more: object = {}) => ({ width: 20, height: 20, items, ...more });
const refusal = (input: unknown) => {
  const checked = checkFloorPlan(input);
  return checked.ok ? null : checked.error;
};

describe("what overlaps", () => {
  test.each([
    ["the same spot", box(0, 0, 2, 2), box(0, 0, 2, 2), true],
    ["one inside the other", box(0, 0, 9, 9), box(3, 3, 1, 1), true],
    ["side by side, touching", box(0, 0, 2, 2), box(2, 0, 2, 2), false],
    ["corner to corner", box(0, 0, 2, 2), box(2, 2, 2, 2), false],
    ["turned a quarter, now in the way", box(0, 0, 6, 2, 90), box(2, 3, 2, 2), true],
    ["turned a quarter, now out of the way", box(0, 2, 6, 2, 90), box(4, 2, 2, 2), false],
    // Their upright outlines cross, the tables themselves do not.
    ["both slanted, apart", box(0, 0, 8, 1, 45), box(3, -3, 8, 1, 45), false],
  ])("%s", (_, a, b, expected) => {
    expect(overlap(a, b)).toBe(expected);
    expect(overlap(b, a)).toBe(expected);
  });

  test("the same table turned by any step touches its own neighbour only when it really does", () => {
    const turns = Array.from({ length: 24 }, (_, i) => i * 15);
    // A square of 2 reaches 1.42 from its middle at most, so 3 apart never touches and 1 apart always does.
    expect(turns.filter((t) => overlap(box(0, 0, 2, 2, t), box(3, 0, 2, 2)))).toEqual([]);
    expect(turns.filter((t) => !overlap(box(0, 0, 2, 2, t), box(1, 0, 2, 2)))).toEqual([]);
  });
});

describe("a plan from outside", () => {
  test("the example plans are good ones", () => {
    expect(refusal(toFloorPlanInput(restaurantPlan()))).toBeNull();
    expect(refusal(toFloorPlanInput(screenPlan()))).toBeNull();
  });

  test("a cinema of 300 seats passes, one more does not", () => {
    const seats = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `S${i}`, x: i % 20, y: Math.floor(i / 20), width: 1, height: 1 }));
    expect(refusal(plan(seats(MAX_FLOOR_ITEMS)))).toBeNull();
    expect(refusal(plan(seats(MAX_FLOOR_ITEMS + 1)))).toContain("at most 300");
  });

  test.each([
    ["two on one spot", plan([table("A", 0, 0), table("B", 1, 1)]), "A and B overlap. Move one of them."],
    ["one over the edge", plan([table("A", 19, 0)]), "A reaches outside the plan, which is 20 by 20."],
    ["one over the edge once turned", plan([table("A", 0, 0, { width: 8, height: 1, turn: 90 })]), "A reaches outside the plan, which is 20 by 20."],
    ["a name twice, in other letters", plan([table("Bar", 0, 0), table("bar", 5, 5)]), "Two are called bar. Give each its own name."],
    ["a label over the edge", plan([table("A", 0, 0)], { marks: [{ label: "Stage", x: 15, y: 0, width: 9, height: 1 }] }), "Stage reaches outside the plan, which is 20 by 20."],
    ["nothing on it", plan([]), "Draw at least one table or seat."],
    ["between two grid lines", plan([table("A", 0.5, 0)]), "x is a whole number from 0 to 200. (items, number 1)"],
    ["no name", plan([table("A", 0, 0), table("  ", 5, 5)]), "A table or seat name is required. (items, number 2)"],
    ["a price below nothing", plan([table("A", 0, 0, { priceCents: -1 })]), "A price in cents is a whole number from 0 to 1000000. (items, number 1)"],
  ])("%s is refused in a sentence", (_, input, sentence) => {
    expect(refusal(input)).toBe(sentence);
  });

  test("anything else is refused too, never thrown on", () => {
    const nonsense: unknown[] = [undefined, null, 7, "plan", [], {}, { width: 9, height: 9, items: [null] }, { ...plan([table("A", 0, 0)]), owner: "me" }];
    expect(nonsense.map(refusal).filter((r) => r === null)).toEqual([]);
  });

  test("a label may lie under tables: a room's floor", () => {
    expect(refusal(plan([table("A", 1, 1)], { marks: [{ label: "Patio", x: 0, y: 0, width: 9, height: 9 }] }))).toBeNull();
  });
});

describe("which table is which after a change", () => {
  const item = (id: string, name: string): FloorItem => ({ id, name, people: 1, priceCents: null, ...box(0, 0, 1, 1) });
  const current = [item("1", "A"), item("2", "B")];
  const next = (...items: { id?: string; name: string }[]) =>
    matchItems(current, items.map((i) => ({ people: 1, priceCents: null, ...box(0, 0, 1, 1), ...i })));
  const ids = (matched: ReturnType<typeof next>) => (matched.ok ? matched.value.map((m) => m?.id ?? null) : matched.error);

  test("by name, whatever the order or the letters", () => expect(ids(next({ name: "b" }, { name: "A" }))).toEqual(["2", "1"]));
  test("by id, so a rename keeps the bookings", () => expect(ids(next({ id: "1", name: "Window" }, { name: "B" }))).toEqual(["1", "2"]));
  test("two that swap names keep their own ids", () => expect(ids(next({ id: "1", name: "B" }, { id: "2", name: "A" }))).toEqual(["1", "2"]));
  test("a new one with the name of one that was renamed is new", () => expect(ids(next({ id: "1", name: "Window" }, { name: "A" }))).toEqual(["1", null]));
  test("an id of another plan is refused", () => expect(ids(next({ id: "9", name: "C" }))).toContain("not on this plan"));
  test("the same id twice is refused", () => expect(ids(next({ id: "1", name: "A" }, { id: "1", name: "C" }))).toBe("Two have the same id."));
});

describe("where a party sits", () => {
  const free = (...people: number[]) => people.map((n, i) => ({ name: `T${i + 1}`, people: n }));
  const seats = (people: number, tables: ReturnType<typeof free>, most = 10) => tablesFor(people, tables, most)?.map((t) => t.name) ?? null;

  test.each([
    ["the smallest that is large enough", 3, free(10, 4, 2, 4), ["T2"]],
    ["no single one is, so the largest and what is still missing", 12, free(4, 10, 2, 4), ["T2", "T3"]],
    ["single seats, the first ones", 3, free(1, 1, 1, 1, 1), ["T1", "T2", "T3"]],
    ["ten at the most", 11, free(...Array<number>(30).fill(1)), null],
    ["nothing free", 1, free(), null],
  ])("%s", (_, people, tables, expected) => expect(seats(people, tables)).toEqual(expected));

  test("a small place gives one booking two tables, so nobody is promised three", () => {
    expect(seats(6, free(2, 2, 2), 2)).toBeNull();
    expect(seats(4, free(2, 2, 2), 2)).toEqual(["T1", "T2"]);
  });

  test("the largest party is exactly the largest one that finds tables", () => {
    for (let round = 0; round < 300; round += 1) {
      const onPlan = 1 + Math.floor(Math.random() * 60);
      const tables = free(...Array.from({ length: Math.floor(Math.random() * onPlan) }, () => 1 + Math.floor(Math.random() * 12)));
      const most = 1 + Math.floor(Math.random() * 10);
      const largest = largestParty(tables, most);
      const group = tablesFor(largest, tables, most);
      expect({ tables, largest, none: tablesFor(largest + 1, tables, most) }).toEqual({ tables, largest, none: null });
      if (largest > 0) expect(new Set(group).size).toBeLessThanOrEqual(most);
      if (largest > 0) expect(group?.reduce((sum, t) => sum + t.people, 0)).toBeGreaterThanOrEqual(largest);
    }
  });
});

test("a plan never gets the number of an earlier one, also after the plan was taken away and the site restarted", () => {
  const path = tmpPath("floor-revisions");
  const registry = openBookableRegistry(path);
  registry.register({ id: "cafe", name: "Café", slotMinutes: 60, timezone: "Europe/Berlin", owner: OWNER });
  const drawn = (revision: number): FloorPlan => ({ width: 9, height: 9, marks: [], items: [{ id: "1", name: "A", people: 1, priceCents: null, ...box(0, 0, 1, 1) }], turnoverMinutes: 0, revision });
  expect(registry.nextFloorRevision("cafe")).toBe(1);
  registry.updateOwned("cafe", OWNER, { floor: drawn(4) });
  registry.updateOwned("cafe", OWNER, { floor: null });
  registry.updateOwned("cafe", OWNER, { floor: null });
  const restarted = openBookableRegistry(path);
  expect(restarted.nextFloorRevision("cafe")).toBe(5);
  expect(Object.keys(restarted.get("cafe") ?? {})).not.toContain("removedFloorRevision");
  restarted.updateOwned("cafe", OWNER, { floor: drawn(5) });
  expect(restarted.nextFloorRevision("cafe")).toBe(6);
});

test("a stored plan that cannot be read is no plan", () => {
  expect(readFloorPlan({ width: 5 })).toBeNull();
  expect(readFloorPlan(undefined)).toBeNull();
});
