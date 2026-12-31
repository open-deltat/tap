import { restaurantPlan, screenPlan } from "@open-deltat/examples/lib/example-plans";
import { MAX_FLOOR_ITEMS, checkFloorPlan, type FloorItem } from "@open-deltat/examples/lib/floor-plan";
import { toFloorPlanInput, type FloorPlanArg } from "@open-deltat/examples/lib/floor-plan-mcp";
import { EMPTY_DRAFT, THINGS, draftOf, type Draft, type Thing } from "./draft";

// Drawings to start from. A calendar of any kind can have a plan, so they are not all of tables.

type Placed = Omit<FloorItem, "id">;

const example = (plan: FloorPlanArg): Draft => {
  const checked = checkFloorPlan(toFloorPlanInput(plan));
  return checked.ok ? draftOf(checked.value) : EMPTY_DRAFT;
};

const placed = ({ word, ...size }: Thing, number: number, x: number, y: number): Placed => ({ ...size, name: `${word} ${number}`, priceCents: null, turn: 0, x, y });

/** Two rows of parking spots with the way between them. */
function parking(): Draft {
  const [spot, inRow, way] = [THINGS["Parking spot"], 10, 6];
  const width = inRow * spot.width + 2;
  return draftOf({
    width,
    height: 2 * spot.height + way + 2,
    marks: [{ label: "Way in", shape: "rect", x: 1, y: 1 + spot.height + 2, width: width - 2, height: way - 4, turn: 0 }],
    items: [0, 1].flatMap((row) => Array.from({ length: inRow }, (_, i) => placed(spot, row * inRow + i + 1, 1 + i * spot.width, 1 + row * (spot.height + way)))),
  });
}

/** Desks in pairs, facing each other, and two rooms to meet in. */
function office(): Draft {
  const { Desk, Room } = THINGS;
  const pairs = [1, 9, 17].flatMap((x, group) => [0, 1, 2, 3].map((i) => placed(Desk, group * 4 + i + 1, x + (i % 2) * Desk.width, 9 + Math.floor(i / 2) * Desk.height)));
  return draftOf({ width: 24, height: 15, marks: [], items: [placed(Room, 1, 1, 1), placed(Room, 2, 15, 1), ...pairs] });
}

/** As many places as the calendar takes bookings at the same time now, side by side. */
export function placesDraft(count: number): Draft {
  const places = Math.min(count, MAX_FLOOR_ITEMS);
  const across = Math.ceil(Math.sqrt(places * 1.5));
  const [size, apart] = [3, 4];
  return draftOf({
    width: Math.max(8, across * apart + 1),
    height: Math.max(8, Math.ceil(places / across) * apart + 1),
    marks: [],
    items: Array.from({ length: places }, (_, i) => placed({ word: "Place", shape: "rect", width: size, height: size, people: 1 }, i + 1, 1 + (i % across) * apart, 1 + Math.floor(i / across) * apart)),
  });
}

/** What the owner can press, and what each begins with. `places` is how many bookings the calendar takes at the same time. */
export const startsFor = (places: number): readonly { readonly label: string; readonly draft: Draft }[] => [
  ...(places > 1 ? [{ label: `Start with ${Math.min(places, MAX_FLOOR_ITEMS)} places`, draft: placesDraft(places) }] : []),
  { label: "Start with a restaurant", draft: example(restaurantPlan()) },
  { label: "Start with a cinema", draft: example(screenPlan()) },
  { label: "Start with an office", draft: office() },
  { label: "Start with a car park", draft: parking() },
  { label: "Start with an empty room", draft: EMPTY_DRAFT },
];
