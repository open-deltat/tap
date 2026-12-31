import { describe, expect, test } from "bun:test";
import { checkFloorPlan, type FloorItem } from "@open-deltat/examples/lib/floor-plan";
import { draftOf, inputOf, itemsOf, misplaced, type Draft } from "./draft";
import { chairsOf, seat, seatEach } from "./seats";

const table = (change: Partial<FloorItem> & Pick<FloorItem, "name">): FloorItem => ({ id: change.name, people: 2, priceCents: null, shape: "round", x: 10, y: 10, width: 3, height: 3, turn: 0, ...change });
const room = (...items: readonly FloorItem[]): Draft => draftOf({ width: 40, height: 30, marks: [], items: [...items] });
const called = (draft: Draft, name: string) => {
  const item = itemsOf(draft).find((i) => i.name === name);
  if (!item) throw new Error(`no ${name}`);
  return item;
};
const looks = ({ shape, width, height, x, y, people }: FloorItem | ReturnType<typeof called>) => ({ shape, size: [width, height], at: [x, y], people });
/** Press + or - once for each step, at the table called T. */
const press = (draft: Draft, ...steps: readonly number[]) =>
  steps.reduce<ReturnType<typeof seat>>(({ draft: d }, by) => seat(d, called(d, "T").key, called(d, "T").people + by), { draft, note: null });

describe("one more or one less at a table", () => {
  test("round for up to four, long from five, and its corner stays where it is", () => {
    const sizes = Array.from({ length: 8 }).reduce<Draft[]>((all) => [...all, press(all.at(-1) ?? room(), 1).draft], [room(table({ name: "T", people: 1 }))]);
    expect(sizes.map((d) => looks(called(d, "T"))).map(({ shape, size }) => `${shape} ${size.join("x")}`)).toEqual([
      "round 3x3", "round 3x3", "round 4x4", "round 4x4", "rect 6x4", "rect 6x4", "rect 8x4", "rect 8x4", "rect 10x4",
    ]);
    expect(sizes.every((d) => called(d, "T").x === 10 && called(d, "T").y === 10)).toBe(true);
  });

  test("plus and then minus is the table from before", () => {
    const start = room(table({ name: "T", people: 4, width: 4, height: 4 }));
    expect(looks(called(press(start, 1, 1, 1, -1, -1, -1).draft, "T"))).toEqual(looks(called(start, "T")));
  });

  test("a square table stays square while it is small", () => {
    expect(looks(called(press(room(table({ name: "T", shape: "rect" })), 1).draft, "T"))).toMatchObject({ shape: "rect", size: [4, 4] });
  });

  test("a long table that stands upright grows upright, also when it was turned", () => {
    const upright = room(table({ name: "T", shape: "rect", people: 6, width: 4, height: 6 }));
    expect(looks(called(press(upright, 1).draft, "T"))).toMatchObject({ size: [4, 8], at: [10, 10] });
    // Turned by 90 degrees it reaches from 11 to 15 and from 9 to 15, and still starts there with two more.
    const turned = room(table({ name: "T", shape: "rect", people: 6, width: 6, height: 4, turn: 90 }));
    expect(looks(called(press(turned, 1).draft, "T"))).toMatchObject({ size: [8, 4], at: [9, 11] });
  });

  test("nobody is ever at nothing, and never more than a plan allows", () => {
    expect(called(press(room(table({ name: "T", people: 1 })), -1).draft, "T").people).toBe(1);
    expect(called(press(room(table({ name: "T", people: 50 })), 1).draft, "T").people).toBe(50);
  });
});

describe("a size the owner chose", () => {
  test("stays, until the chairs do not fit around it any more", () => {
    const stool = room(table({ name: "T", people: 1, width: 2, height: 2 }));
    expect(looks(called(press(stool, 1).draft, "T"))).toMatchObject({ size: [2, 2], people: 2 });
    expect(looks(called(press(stool, 1, 1, 1, 1, 1, 1).draft, "T"))).toMatchObject({ size: [8, 4], people: 7 });
    const own = room(table({ name: "T", people: 2, shape: "rect", width: 5, height: 3 }));
    expect(looks(called(press(own, 1, 1, 1, 1).draft, "T"))).toMatchObject({ size: [5, 3], people: 6 });
  });

  test("a desk with chairs on both sides is deep enough for more than two", () => {
    const desk = room(table({ name: "T", people: 1, shape: "rect", width: 3, height: 2 }));
    expect(looks(called(press(desk, 1).draft, "T"))).toMatchObject({ size: [3, 2], people: 2 });
    expect(looks(called(press(desk, 1, 1).draft, "T"))).toMatchObject({ size: [4, 4], people: 3 });
  });

  test("a room and a cinema seat keep theirs whatever the number", () => {
    const meeting = table({ name: "T", shape: "rect", people: 6, width: 8, height: 6 });
    expect(looks(called(seat(room(meeting), called(room(meeting), "T").key, 6).draft, "T"))).toMatchObject({ size: [8, 6] });
    const drawn = room(meeting, table({ name: "A1", shape: "rect", people: 1, x: 0, y: 0, width: 1, height: 1 }));
    const all = seatEach(drawn, itemsOf(drawn), () => 40);
    expect(itemsOf(all.draft).map((i) => [i.width, i.height, i.people])).toEqual([[8, 6, 40], [1, 1, 40]]);
    expect(all.note).toBeNull();
  });

  test("a table longer than it has to be does not get shorter by one more person", () => {
    expect(looks(called(press(room(table({ name: "T", shape: "rect", people: 4, width: 10, height: 4 })), 1).draft, "T"))).toMatchObject({ size: [10, 4], people: 5 });
  });
});

describe("no room to grow", () => {
  const four = table({ name: "T", people: 4, width: 4, height: 4 });

  test("beside a neighbour it moves to the nearest free place, and says so", () => {
    const { draft, note } = press(room(four, table({ name: "Next", x: 15, y: 10 })), 1);
    expect(looks(called(draft, "T"))).toMatchObject({ size: [6, 4], at: [9, 10], people: 5 });
    expect(note).toEqual({ text: "T moved over a little, to fit 5.", fits: true });
    expect(misplaced(draft).size).toBe(0);
  });

  test("in a narrow aisle it stands the other way", () => {
    const { draft, note } = press(room(four, table({ name: "Left", x: 6, y: 10, width: 4, height: 4 }), table({ name: "Right", x: 14, y: 10, width: 4, height: 4 })), 1);
    expect(looks(called(draft, "T"))).toMatchObject({ size: [4, 6], at: [10, 10] });
    expect(note?.text).toBe("T stands the other way now, to fit 5.");
  });

  test("shut in on all sides it seats them, keeps its size and says what is in the way", () => {
    const tight = draftOf({ width: 8, height: 4, marks: [], items: [table({ name: "T", people: 4, x: 0, y: 0, width: 4, height: 4 }), table({ name: "Next", x: 4, y: 0, width: 4, height: 4 })] });
    const { draft, note } = press(tight, 1);
    expect(looks(called(draft, "T"))).toMatchObject({ size: [4, 4], at: [0, 0], people: 5 });
    expect(note).toEqual({ text: "Next is in the way, so T seats 5 but keeps its size.", fits: false });
    const alone = draftOf({ width: 4, height: 4, marks: [], items: [table({ name: "T", people: 4, x: 0, y: 0, width: 4, height: 4 })] });
    expect(press(alone, 1).note?.text).toStartWith("The wall is in the way");
  });

  test("once there is room again, the next person gets the larger table", () => {
    const small = room(table({ name: "T", people: 5, width: 4, height: 4 }));
    expect(looks(called(press(small, 1).draft, "T"))).toMatchObject({ size: [6, 4], people: 6 });
  });

  test("a full restaurant, a hundred presses: nothing ever overlaps", () => {
    const names = Array.from({ length: 24 }, (_, i) => `T${i}`);
    const full = room(...names.map((name, i) => table({ name, x: (i % 6) * 6, y: Math.floor(i / 6) * 6, people: 1 + (i % 4), width: i % 4 < 2 ? 3 : 4, height: i % 4 < 2 ? 3 : 4 })));
    const after = Array.from({ length: 100 }).reduce<Draft>((d, _, i) => {
      const item = called(d, names[(i * 7) % 24] ?? "");
      return seat(d, item.key, item.people + (i % 5 === 0 ? -1 : 1)).draft;
    }, full);
    expect(misplaced(after).size).toBe(0);
    expect(checkFloorPlan(inputOf(after, 0)).ok).toBe(true);
  });
});

test("chairs: one for each person, none for a stool, a parking spot or a room", () => {
  const chairs = (change: Partial<FloorItem>) => chairsOf(table({ name: "T", ...change })).length;
  expect([1, 2, 7].map((people) => chairs({ people, width: 4, height: 4 }))).toEqual([1, 2, 7]);
  expect(chairs({ people: 9, shape: "rect", width: 10, height: 4 })).toBe(9);
  expect([chairs({ people: 1, width: 2, height: 2 }), chairs({ people: 1, shape: "rect", width: 3, height: 5 }), chairs({ people: 8, shape: "rect", width: 8, height: 6 })]).toEqual([0, 0, 0]);
});
