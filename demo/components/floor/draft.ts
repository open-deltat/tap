import {
  MAX_FLOOR_SIDE,
  MIN_FLOOR_SIDE,
  TURN_STEP,
  cornersOf,
  overlap,
  type FloorBox,
  type FloorItem,
  type FloorMark,
  type FloorPlan,
  type FloorPlanInput,
} from "@open-deltat/examples/lib/floor-plan";

// A plan while it is being drawn. Unlike a saved one it may be wrong for a moment, two tables on one
// spot for example: the editor marks those and saving refuses them.

type ItemFields = Omit<FloorItem, "id"> & { readonly id?: string };
/** Something drawn. `key` lasts for the editing; an item's `id` is its deltat resource once it is saved. */
export type DraftItem = ItemFields & { readonly kind: "item"; readonly key: string };
export type DraftMark = FloorMark & { readonly kind: "mark"; readonly key: string };
export type Drawn = DraftItem | DraftMark;

export interface Draft {
  readonly width: number;
  readonly height: number;
  /** Labels are drawn under tables, in this order otherwise. */
  readonly things: readonly Drawn[];
}

const isItem = (thing: Drawn): thing is DraftItem => thing.kind === "item";
export const itemsOf = (draft: Draft): DraftItem[] => draft.things.filter(isItem);
const newKey = () => crypto.randomUUID();

export const EMPTY_DRAFT: Draft = { width: 32, height: 24, things: [] };

export function draftOf(plan: Pick<FloorPlan, "width" | "height" | "marks"> & { items: readonly ItemFields[] }): Draft {
  return {
    width: plan.width,
    height: plan.height,
    things: [
      ...plan.marks.map((m): Drawn => ({ ...m, kind: "mark", key: newKey() })),
      ...plan.items.map((i): Drawn => ({ ...i, kind: "item", key: newKey() })),
    ],
  };
}

export function inputOf(draft: Draft, revision: number): FloorPlanInput {
  return {
    width: draft.width,
    height: draft.height,
    revision,
    items: itemsOf(draft).map(({ kind: _kind, key: _key, ...item }) => item),
    marks: draft.things.flatMap((t) => (t.kind === "mark" ? [{ label: t.label, shape: t.shape, x: t.x, y: t.y, width: t.width, height: t.height, turn: t.turn }] : [])),
  };
}

const centre = (b: FloorBox) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });
/** Far apart is settled by distance alone, which keeps a plan of 300 seats quick to drag on. */
const mayTouch = (a: FloorBox, b: FloorBox) => {
  const [ca, cb] = [centre(a), centre(b)];
  return Math.hypot(ca.x - cb.x, ca.y - cb.y) < (Math.hypot(a.width, a.height) + Math.hypot(b.width, b.height)) / 2;
};
export const clash = (a: FloorBox, b: FloorBox) => mayTouch(a, b) && overlap(a, b);

const NEARLY = 1e-6;
export const inside = (draft: Pick<Draft, "width" | "height">, box: FloorBox) =>
  cornersOf(box).every((c) => c.x >= -NEARLY && c.y >= -NEARLY && c.x <= draft.width + NEARLY && c.y <= draft.height + NEARLY);

/** What cannot stay where it is: on top of something else people book, or through the wall. */
export function misplaced(draft: Draft): ReadonlySet<string> {
  const items = itemsOf(draft);
  const onTop = items.flatMap((a, i) => items.slice(i + 1).flatMap((b) => (clash(a, b) ? [a.key, b.key] : [])));
  return new Set([...onTop, ...draft.things.filter((t) => !inside(draft, t)).map((t) => t.key)]);
}

export function patch(draft: Draft, key: string, change: Partial<Omit<DraftItem, "kind" | "key">> & { label?: string }): Draft {
  return { ...draft, things: draft.things.map((t) => (t.key === key ? ({ ...t, ...change } as Drawn) : t)) };
}

/** Move these together, as far as the walls allow, so a row keeps its shape in a corner. */
export function move(draft: Draft, keys: ReadonlySet<string>, dx: number, dy: number): Draft {
  const corners = draft.things.filter((t) => keys.has(t.key)).flatMap(cornersOf);
  if (corners.length === 0) return draft;
  const room = (side: number, at: readonly number[], by: number) => {
    const least = Math.ceil(-Math.min(...at) - NEARLY);
    const most = Math.floor(side - Math.max(...at) + NEARLY);
    return least > most ? by : Math.min(Math.max(by, least), most);
  };
  const [x, y] = [room(draft.width, corners.map((c) => c.x), dx), room(draft.height, corners.map((c) => c.y), dy)];
  return { ...draft, things: draft.things.map((t) => (keys.has(t.key) ? { ...t, x: t.x + x, y: t.y + y } : t)) };
}

export function resize(draft: Draft, key: string, width: number, height: number): Draft {
  const thing = draft.things.find((t) => t.key === key);
  if (!thing) return draft;
  const fit = (size: number, from: number, side: number) => Math.max(1, Math.min(size, side - from));
  return patch(draft, key, { width: fit(width, thing.x, draft.width), height: fit(height, thing.y, draft.height) });
}

export const turn = (draft: Draft, keys: ReadonlySet<string>, steps: number): Draft => ({
  ...draft,
  things: draft.things.map((t) => (keys.has(t.key) ? { ...t, turn: (t.turn + steps * TURN_STEP + 360) % 360 } : t)),
});

export const remove = (draft: Draft, keys: ReadonlySet<string>): Draft => ({ ...draft, things: draft.things.filter((t) => !keys.has(t.key)) });

export const resizeRoom = (draft: Draft, size: Partial<Pick<Draft, "width" | "height">>): Draft => {
  const side = (n: number) => Math.min(MAX_FLOOR_SIDE, Math.max(MIN_FLOOR_SIDE, n));
  return { ...draft, width: side(size.width ?? draft.width), height: side(size.height ?? draft.height) };
};

const lower = (name: string) => name.toLocaleLowerCase("en");

/** "Table 4" is "Table " and 4; "Bar" is "Bar" and no number. */
function splitNumber(name: string): { word: string; number: number | null } {
  const digits = [...name].reverse().findIndex((c) => c < "0" || c > "9");
  const length = digits === -1 ? name.length : digits;
  return length === 0 ? { word: name, number: null } : { word: name.slice(0, -length), number: Number(name.slice(-length)) };
}

function nextName(word: string, taken: ReadonlySet<string>): string {
  let number = 1;
  while (taken.has(lower(`${word}${number}`))) number += 1;
  return `${word}${number}`;
}

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
/** A to Z, then AA to ZZ, as rows are named in a cinema. */
const ROW_NAMES = [...ALPHABET, ...[...ALPHABET].flatMap((a) => [...ALPHABET].map((b) => a + b))];

const nextRow = (items: readonly DraftItem[]): string => {
  const words = new Set(items.map((i) => splitNumber(i.name).word));
  return ROW_NAMES.find((row) => !words.has(row)) ?? "Row ";
};

/** The first place, row by row from the top left, where this box covers nothing. Null when the room is full. */
function freeSpot(draft: Draft, size: Pick<FloorBox, "width" | "height">): { x: number; y: number } | null {
  for (let y = 1; y + size.height <= draft.height; y += 1) {
    for (let x = 1; x + size.width <= draft.width; x += 1) {
      const box: FloorBox = { ...size, x, y, shape: "rect", turn: 0 };
      if (!draft.things.some((t) => clash(t, box))) return { x, y };
    }
  }
  return null;
}

type Added = { readonly draft: Draft; readonly keys: ReadonlySet<string> };
const adding = (draft: Draft, things: readonly Drawn[]): Added => ({
  draft: { ...draft, things: [...draft.things, ...things] },
  keys: new Set(things.map((t) => t.key)),
});

/** What the first word of its name is, and how it looks. All of them are the same kind of thing, so renamed it can be a court or a chair. */
export type Thing = Pick<FloorItem, "shape" | "width" | "height" | "people"> & { readonly word: string };
export const THINGS = {
  Table: { word: "Table", shape: "round", width: 4, height: 4, people: 4 },
  Desk: { word: "Desk", shape: "rect", width: 3, height: 2, people: 1 },
  Room: { word: "Room", shape: "rect", width: 8, height: 6, people: 6 },
  "Parking spot": { word: "Spot", shape: "rect", width: 3, height: 5, people: 1 },
} as const satisfies Record<string, Thing>;

export function addThing(draft: Draft, { word, ...size }: Thing): Added {
  const name = nextName(`${word} `, new Set(itemsOf(draft).map((i) => lower(i.name))));
  return adding(draft, [{ kind: "item", key: newKey(), name, priceCents: null, turn: 0, ...size, ...(freeSpot(draft, size) ?? { x: 0, y: 0 }) }]);
}

export function addLabel(draft: Draft): Added {
  const size = { width: 8, height: 2 };
  return adding(draft, [{ kind: "mark", key: newKey(), label: "Label", shape: "rect", turn: 0, ...size, ...(freeSpot(draft, size) ?? { x: 0, y: 0 }) }]);
}

/** A row of single seats, side by side, named after the next free letter. The room grows when the row is longer. */
export function addRow(draft: Draft, seats: number): Added {
  const room = resizeRoom(draft, { width: Math.max(draft.width, seats + 2) });
  const row = nextRow(itemsOf(draft));
  const { x, y } = freeSpot(room, { width: seats, height: 1 }) ?? { x: 0, y: 0 };
  return adding(
    room,
    Array.from({ length: seats }, (_, i): Drawn => ({ kind: "item", key: newKey(), name: `${row}${i + 1}`, people: 1, priceCents: null, shape: "rect", x: x + i, y, width: 1, height: 1, turn: 0 }))
  );
}

/** Copies, below the originals when there is room. A row A1 to A12 becomes the next row, B1 to B12. */
export function duplicate(draft: Draft, keys: ReadonlySet<string>): Added {
  const originals = draft.things.filter((t) => keys.has(t.key));
  const items = originals.filter(isItem);
  const words = new Set(items.map((i) => splitNumber(i.name).word));
  const [word] = words;
  const row = items.length > 1 && words.size === 1 && word !== undefined && ROW_NAMES.includes(word) ? nextRow(itemsOf(draft)) : null;

  const taken = new Set(itemsOf(draft).map((i) => lower(i.name)));
  const copies = originals.map((t): Drawn => {
    if (t.kind === "mark") return { ...t, key: newKey() };
    const { id: _id, ...item } = t;
    const { word: own, number } = splitNumber(t.name);
    const name = row !== null ? `${row}${number}` : nextName(number === null ? `${own} ` : own, taken);
    taken.add(lower(name));
    return { ...item, name, key: newKey() };
  });

  const [ys, xs] = [originals.flatMap((t) => [t.y, t.y + t.height]), originals.flatMap((t) => [t.x, t.x + t.width])];
  const [down, right] = [Math.max(...ys) - Math.min(...ys), Math.max(...xs) - Math.min(...xs)];
  const spots = [
    { x: 0, y: down },
    { x: right, y: 0 },
    { x: 0, y: -down },
    { x: -right, y: 0 },
  ];
  const at = (spot: { x: number; y: number }) => copies.map((c) => ({ ...c, x: c.x + spot.x, y: c.y + spot.y }));
  const fits = (moved: readonly Drawn[]) => moved.every((c) => inside(draft, c) && !itemsOf(draft).some((i) => clash(i, c)));
  // Nowhere free: on top of the originals and marked, one step over so that both can be seen.
  const placed = spots.map(at).find(fits);
  const added = adding(draft, placed ?? copies);
  return placed ? added : { ...added, draft: move(added.draft, added.keys, 1, 1) };
}
