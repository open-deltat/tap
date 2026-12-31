import { MAX_ITEM_PEOPLE, cornersOf, type FloorBox, type FloorItem } from "@open-deltat/examples/lib/floor-plan";
import { clash, inside, itemsOf, patch, type Draft, type DraftItem } from "./draft";

// People at a table: the chairs drawn around it, and the size it takes when there are more or fewer.
// A table keeps its place on the plan. Where the new size does not fit, the nearest place that does is
// taken, and the owner is told.

type Size = Pick<FloorItem, "shape" | "width" | "height">;
type Seated = Size & Pick<FloorItem, "people">;

const CHAIR = { deep: 0.4, wide: 0.9 };
/** From here on it is a room or a court, and chairs along its walls would say something wrong. */
const ROOM_SIDE = 6;

/** How far the chairs reach into the item's own ground. */
export const CHAIR_DEEP = CHAIR.deep;

/** One chair for each person, drawn inside the item's own ground so that neighbours never touch. */
export function chairsOf({ shape, width, height, people }: Seated) {
  const [long, short] = [Math.max(width, height), Math.min(width, height)];
  if (short < 2 || (shape === "rect" && short >= ROOM_SIDE)) return [];
  // Something for one is a table only when it is round and has the size of one. A square can be a parking spot.
  if (people === 1 && (shape === "rect" || short < 3)) return [];
  if (shape === "round") {
    const wide = Math.min(CHAIR.wide, (short * Math.PI * 0.7) / people);
    return Array.from({ length: people }, (_, i) => ({ x: (width - wide) / 2, y: 0, width: wide, height: CHAIR.deep, turn: (360 / people) * i }));
  }
  // Along the two long sides, the odd one on the first.
  return [Math.ceil(people / 2), Math.floor(people / 2)].flatMap((count, side) =>
    Array.from({ length: count }, (_, i) => {
      const wide = Math.min(CHAIR.wide, (long / count) * 0.8);
      const along = ((i + 0.5) * long) / count - wide / 2;
      const across = side === 0 ? 0 : short - CHAIR.deep;
      return width >= height
        ? { x: along, y: across, width: wide, height: CHAIR.deep, turn: 0 }
        : { x: across, y: along, width: CHAIR.deep, height: wide, turn: 0 };
    })
  );
}

/** The usual table for this many, in squares of about 25 cm: small ones as they are now, larger ones long. */
function tableFor(people: number, now: Size): Size {
  const side = people <= 2 ? 3 : 4;
  if (people <= 4) return { shape: now.width === now.height ? now.shape : "round", width: side, height: side };
  const long = 2 * Math.ceil(people / 2);
  return now.height > now.width ? { shape: "rect", width: 4, height: long } : { shape: "rect", width: long, height: 4 };
}

const sameSize = (a: Size, b: Size) => Math.min(a.width, a.height) === Math.min(b.width, b.height) && Math.max(a.width, a.height) === Math.max(b.width, b.height);
const area = ({ width, height }: Size) => width * height;
/** A size `tableFor` gives to somebody, so one the owner need not have chosen. */
const isUsual = ({ width, height }: Size) => {
  const [long, short] = [Math.max(width, height), Math.min(width, height)];
  return (long === 3 && short === 3) || (short === 4 && (long === 4 || (long >= 6 && long % 2 === 0)));
};
/** Whether this many chairs have room side by side, and leave something of a desk between them. Always where none are drawn. */
const hasRoom = (item: Seated) => {
  const chairs = chairsOf(item);
  if (chairs.length > 2 && Math.min(item.width, item.height) < 3) return false;
  return chairs.every((c) => Math.max(c.width, c.height) >= CHAIR.wide * 0.8);
};

/**
 * The size with this many people. A table of the usual size keeps being one. A size the owner chose
 * stays, until the chairs do not fit around it any more.
 */
function sizeWith(item: Seated, people: number): Size {
  const usual = tableFor(people, item);
  if (sameSize(item, tableFor(item.people, item))) return usual;
  const outgrown = people > item.people && (isUsual(item) || !hasRoom({ ...item, people }));
  return outgrown && area(usual) > area(item) ? usual : item;
}

/** Where it starts at the top and the left once it is turned. */
export const topLeft = (box: FloorBox) => {
  const corners = cornersOf(box);
  return { x: Math.min(...corners.map((c) => c.x)), y: Math.min(...corners.map((c) => c.y)) };
};

/** As far as a table is moved to make a size fit. Farther away it would be a different place in the room. */
const NEAR = 6;
/** Standing the other way round counts as much as this many squares of moving. */
const OTHER_WAY = 2.5;
const STEPS = Array.from({ length: 2 * NEAR + 1 }, (_, i) => i - NEAR);

export interface Seating {
  readonly draft: Draft;
  /** What happened beyond the chairs, for the owner to read. */
  readonly note: { readonly text: string; readonly fits: boolean } | null;
}

/** Seat this many at an item. The number always counts, even when there is no room for a larger table. */
export function seat(draft: Draft, key: string, wanted: number): Seating {
  const item = itemsOf(draft).find((i) => i.key === key);
  const people = Math.min(MAX_ITEM_PEOPLE, Math.max(1, wanted));
  if (!item || people === item.people) return { draft, note: null };
  const size = sizeWith(item, people);
  if (size.shape === item.shape && size.width === item.width && size.height === item.height) return { draft: patch(draft, key, { people }), note: null };

  const others = itemsOf(draft).filter((i) => i.key !== key);
  const corner = topLeft(item);
  /** With this size, its top left where it was. */
  const inPlace = (as: Size): DraftItem => {
    const moved = topLeft({ ...item, ...as });
    return { ...item, ...as, people, x: item.x + Math.round(corner.x - moved.x), y: item.y + Math.round(corner.y - moved.y) };
  };
  const here = inPlace(size);
  const turned = inPlace({ ...size, width: size.height, height: size.width });
  const fits = (box: DraftItem) => box.x >= 0 && box.y >= 0 && inside(draft, box) && !others.some((o) => clash(o, box));
  const spots = [
    { from: here, extra: 0 },
    ...(size.width === size.height ? [] : [{ from: turned, extra: OTHER_WAY }]),
  ].flatMap(({ from, extra }) => STEPS.flatMap((dx) => STEPS.map((dy) => ({ from, dx, dy, cost: Math.hypot(dx, dy) + extra }))));
  const found = spots.toSorted((a, b) => a.cost - b.cost).find(({ from, dx, dy }) => fits({ ...from, x: from.x + dx, y: from.y + dy }));

  if (!found) {
    const inTheWay = others.find((o) => clash(o, here))?.name ?? "The wall";
    return { draft: patch(draft, key, { people }), note: { text: `${inTheWay} is in the way, so ${item.name} seats ${people} but keeps its size.`, fits: false } };
  }
  const { from, dx, dy } = found;
  const { shape, width, height } = from;
  const changed = [from === turned ? "stands the other way now" : null, dx !== 0 || dy !== 0 ? "moved over a little" : null].filter((c) => c !== null);
  return {
    draft: patch(draft, key, { people, shape, width, height, x: from.x + dx, y: from.y + dy }),
    note: changed.length === 0 ? null : { text: `${item.name} ${changed.join(" and ")}, to fit ${people}.`, fits: true },
  };
}

/** The same for several, one after the other. Told is what happened to the last one it says something about. */
export const seatEach = (draft: Draft, items: readonly DraftItem[], people: (item: DraftItem) => number): Seating =>
  items.reduce<Seating>(
    (before, item) => {
      const next = seat(before.draft, item.key, people(item));
      return { draft: next.draft, note: next.note ?? before.note };
    },
    { draft, note: null }
  );
