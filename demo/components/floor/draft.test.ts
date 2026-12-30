import { describe, expect, test } from "bun:test";
import { checkFloorPlan } from "@open-deltat/examples/lib/floor-plan";
import { EMPTY_DRAFT, TABLES, addLabel, addRow, addTable, draftOf, duplicate, inputOf, itemsOf, misplaced, move, patch, remove, resize, resizeRoom, turn, type Draft } from "./draft";

const names = (draft: Draft) => itemsOf(draft).map((i) => i.name);
const saves = (draft: Draft) => checkFloorPlan(inputOf(draft, 0)).ok;
const last = (draft: Draft) => {
  const item = itemsOf(draft).at(-1);
  if (!item) throw new Error("nothing drawn");
  return item;
};

describe("drawing a place from nothing", () => {
  test("forty tables of every size find their own spot and name, and the plan can be saved", () => {
    const sizes = Object.values(TABLES);
    const drawn = Array.from({ length: 40 }).reduce<Draft>((draft, _, i) => addTable(draft, sizes[i % 3] ?? TABLES["Table for 2"]).draft, { ...EMPTY_DRAFT, width: 60, height: 60 });
    expect(new Set(names(drawn)).size).toBe(40);
    expect(misplaced(drawn).size).toBe(0);
    expect(saves(drawn)).toBe(true);
  });

  test("a cinema: one row, copied nine times, is A to J with twelve seats each", () => {
    const first = addRow(EMPTY_DRAFT, 12);
    const all = Array.from({ length: 9 }).reduce<ReturnType<typeof duplicate>>((at) => duplicate(at.draft, at.keys), first);
    expect(names(all.draft).slice(-12)).toEqual(Array.from({ length: 12 }, (_, i) => `J${i + 1}`));
    expect(names(all.draft)).toHaveLength(120);
    expect(saves(all.draft)).toBe(true);
  });

  test("a row longer than the room makes the room wider", () => {
    expect(addRow(EMPTY_DRAFT, 40).draft.width).toBe(42);
  });

  test("a full room still takes a table, marked until it is moved", () => {
    const full = addTable(resizeRoom(EMPTY_DRAFT, { width: 4, height: 4 }), { ...TABLES["Table for 2"], width: 4, height: 4 }).draft;
    const { draft, keys } = addTable(full, TABLES["Table for 2"]);
    expect([...keys].every((k) => misplaced(draft).has(k))).toBe(true);
    expect(saves(draft)).toBe(false);
  });
});

describe("moving", () => {
  test("a row pushed into the corner stops at the wall with its shape kept", () => {
    const { draft, keys } = addRow(EMPTY_DRAFT, 5);
    expect(itemsOf(move(draft, keys, 999, 999)).map((i) => [i.x, i.y])).toEqual([27, 28, 29, 30, 31].map((x) => [x, 23]));
    expect(itemsOf(move(draft, keys, -999, -999)).map((i) => i.x)).toEqual([0, 1, 2, 3, 4]);
  });

  test("a slanted table stops where its corners are, on a whole square", () => {
    const { draft, keys } = addTable(EMPTY_DRAFT, TABLES["Long table"]);
    const moved = move(turn(draft, keys, 3), keys, 999, 999);
    expect(misplaced(moved).size).toBe(0);
    expect(Number.isInteger(last(moved).x) && Number.isInteger(last(moved).y)).toBe(true);
  });

  test("turning goes round, both ways", () => {
    const { draft, keys } = addTable(EMPTY_DRAFT, TABLES["Long table"]);
    expect(last(turn(draft, keys, -1)).turn).toBe(345);
    expect(last(turn(turn(draft, keys, 23), keys, 1)).turn).toBe(0);
  });

  test("a table is never smaller than one square nor larger than the room", () => {
    const { draft } = addTable(EMPTY_DRAFT, TABLES["Table for 2"]);
    const { key } = last(draft);
    expect(last(resize(draft, key, -5, 0))).toMatchObject({ width: 1, height: 1 });
    expect(last(resize(draft, key, 999, 999))).toMatchObject({ width: 31, height: 23 });
  });

  test("two on one spot are both marked, a label under a table is not", () => {
    const one = addTable(EMPTY_DRAFT, TABLES["Table for 2"]).draft;
    const two = addTable(one, TABLES["Table for 2"]).draft;
    const { key } = last(two);
    expect(misplaced(patch(two, key, { x: last(one).x + 1, y: last(one).y })).size).toBe(2);
    const labelled = addLabel(one).draft;
    const label = labelled.things.find((t) => t.kind === "mark");
    expect(misplaced(patch(labelled, label?.key ?? "", { x: 0, y: 0 })).size).toBe(0);
  });
});

test("a copy is a new table: next number, no id", () => {
  const saved = draftOf({ width: 20, height: 20, marks: [], items: [{ id: "T", name: "Table 1", people: 4, priceCents: 500, shape: "rect", x: 1, y: 1, width: 4, height: 4, turn: 0 }] });
  const { draft } = duplicate(saved, new Set([last(saved).key]));
  expect(last(draft)).toMatchObject({ name: "Table 2", people: 4, priceCents: 500, y: 5 });
  expect(last(draft).id).toBeUndefined();
  expect(inputOf(draft, 3)).toMatchObject({ revision: 3, items: [{ id: "T", name: "Table 1" }, { name: "Table 2" }] });
  expect(names(remove(draft, new Set([last(draft).key])))).toEqual(["Table 1"]);
});

test("300 seats are checked well within a frame's worth of patience", () => {
  const rows = Array.from({ length: 14 }).reduce<ReturnType<typeof duplicate>>((at) => duplicate(at.draft, at.keys), addRow({ ...EMPTY_DRAFT, height: 40 }, 20));
  expect(itemsOf(rows.draft)).toHaveLength(300);
  const started = performance.now();
  misplaced(rows.draft);
  expect(performance.now() - started).toBeLessThan(60);
});
