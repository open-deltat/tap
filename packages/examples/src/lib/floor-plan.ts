import { z } from "zod";
import type { Outcome } from "./bookable-service";
import { CEILINGS, type BookingRules } from "./booking-rules";
import { collapseDisplayText } from "./display-text";

// The drawing of a place: which tables, seats or spots it has, and where each one stands. Every item
// is a deltat resource of its own under the calendar's, so each is held and booked by itself and all
// of them share the calendar's opening hours. The drawing stays here; deltat knows only time
// (NOT-02, MODEL-09).
//
// An assistant (the set_floor_plan tool) and a person (the editor on the dashboard) write the same
// FloorPlanInput, so either can go on from what the other made (VIS-10, VIS-11).
//
// Positions are whole grid units, which is why everything snaps. A unit is whatever the owner takes
// it for; 25 cm works for most rooms.

export const MAX_FLOOR_ITEMS = 300;
/**
 * How many tables or seats one account may hold at once, over all its holds, and have for the same
 * time, held or booked. Where the owner has not said: a quarter of the plan, so that nobody takes a
 * place off sale for free, but always two. On a list of people or rooms (people-list.ts) it is one:
 * nobody sees two doctors at once.
 */
export const mostTogetherAt = ({ rules, floor }: { readonly rules: Pick<BookingRules, "mostTogether">; readonly floor: { readonly items: readonly unknown[]; readonly kind?: "list" } }): number =>
  rules.mostTogether ?? (floor.kind === "list" ? 1 : Math.min(CEILINGS.together, Math.max(2, Math.floor(floor.items.length / 4))));

type Seats = Pick<FloorItem, "people">;

/**
 * Where a party sits: the smallest table that is large enough, and otherwise the fewest that do together,
 * at `most` (mostTogetherAt). Null when even those are too few. Of equal ones the first given is taken.
 */
export function tablesFor<T extends Seats>(people: number, free: readonly T[], most: number): readonly T[] | null {
  const left = free.toSorted((a, b) => a.people - b.people);
  const group: T[] = [];
  let missing = people;
  while (group.length < most) {
    const enough = left.find((t) => t.people >= missing);
    if (enough) return [...group, enough];
    const largest = left.find((t) => t.people === left.at(-1)?.people);
    if (!largest) return null;
    left.splice(left.indexOf(largest), 1);
    group.push(largest);
    missing -= largest.people;
  }
  return null;
}

/** The most people `tablesFor` finds room for. */
export const largestParty = (free: readonly Seats[], most: number): number =>
  free
    .map((t) => t.people)
    .sort((a, b) => b - a)
    .slice(0, most)
    .reduce((sum, n) => sum + n, 0);

export const MAX_FLOOR_MARKS = 60;
export const MIN_FLOOR_SIDE = 4;
export const MAX_FLOOR_SIDE = 200;
export const MAX_ITEM_PEOPLE = 50;
export const MAX_ITEM_NAME_LENGTH = 24;
const MAX_MARK_LABEL_LENGTH = 40;
export const TURN_STEP = 15;

export const FLOOR_SHAPES = ["rect", "round"] as const;
export type FloorShape = (typeof FLOOR_SHAPES)[number];

export const whole = (what: string, min: number, max: number) => {
  const error = `${what} is a whole number from ${min} to ${max}.`;
  return z.number(error).int(error).min(min, error).max(max, error);
};
export const text = (what: string, maxLength: number) =>
  z
    .string(`A ${what} is text.`)
    .transform(collapseDisplayText)
    .pipe(z.string().min(1, `A ${what} is required.`).max(maxLength, `A ${what} can be at most ${maxLength} characters.`));

const box = {
  shape: z.enum(FLOOR_SHAPES, `A shape is one of: ${FLOOR_SHAPES.join(", ")}.`).default("rect"),
  x: whole("x", 0, MAX_FLOOR_SIDE),
  y: whole("y", 0, MAX_FLOOR_SIDE),
  width: whole("A width", 1, MAX_FLOOR_SIDE),
  height: whole("A height", 1, MAX_FLOOR_SIDE),
  turn: whole("A turn", 0, 360 - TURN_STEP).multipleOf(TURN_STEP, `A turn goes in steps of ${TURN_STEP} degrees.`).default(0),
};

const ItemFields = z.strictObject({
  name: text("name", MAX_ITEM_NAME_LENGTH),
  people: whole("People", 1, MAX_ITEM_PEOPLE).default(1),
  priceCents: whole("A price in cents", 0, 1_000_000).nullable().default(null),
  ...box,
});
const MarkFields = z.strictObject({ label: text("label", MAX_MARK_LABEL_LENGTH), ...box });

const size = {
  width: whole("The width of the plan", MIN_FLOOR_SIDE, MAX_FLOOR_SIDE),
  height: whole("The height of the plan", MIN_FLOOR_SIDE, MAX_FLOOR_SIDE),
};
const marks = z.array(MarkFields).max(MAX_FLOOR_MARKS, `A plan has at most ${MAX_FLOOR_MARKS} labels.`).default([]);

export const FloorPlanInputSchema = z.strictObject({
  ...size,
  items: z
    /** `id` keeps an item that is already there; without one, an item of the same name is kept. */
    .array(ItemFields.extend({ id: z.string().max(64).optional() }))
    .min(1, "Draw at least one thing people can book.")
    .max(MAX_FLOOR_ITEMS, `A plan has at most ${MAX_FLOOR_ITEMS} things to book.`),
  marks,
  /** The revision this was drawn from. Saving over a plan is refused without it, and when that plan has changed since. */
  revision: z.number().int().optional(),
});
export type FloorPlanInput = z.input<typeof FloorPlanInputSchema>;
export type ReadFloorPlanInput =z.output<typeof FloorPlanInputSchema>;

const StoredFloorPlan = z.object({
  ...size,
  items: z.array(ItemFields.extend({ id: z.string() })).min(1).max(MAX_FLOOR_ITEMS),
  marks,
  /** Minutes kept free after each booking. A copy of what deltat has on every item, so the times on offer can be told without asking. */
  turnoverMinutes: z.number().int().min(0),
  /** How many bookings the calendar itself took at the same time before it had a plan. It gets that back when the plan is taken away. */
  placesBefore: z.number().int().min(1).optional(),
  revision: z.number().int(),
});

/** A stored plan. */
export type FloorPlan = Readonly<z.output<typeof StoredFloorPlan>>;
/** Something on the plan that can be booked. `id` is its deltat resource and its booking link. */
export type FloorItem = Readonly<FloorPlan["items"][number]>;
/** Something that is only drawn: a stage, a wall, the name of a room. */
export type FloorMark = Readonly<FloorPlan["marks"][number]>;
export type FloorBox = Readonly<Pick<FloorItem, "shape" | "x" | "y" | "width" | "height" | "turn">>;

/** A plan as this version understands it, or null. */
export function readFloorPlan(stored: unknown): FloorPlan | null {
  const parsed = StoredFloorPlan.safeParse(stored);
  return parsed.success ? parsed.data : null;
}

interface Point {
  readonly x: number;
  readonly y: number;
}

/** The four corners after the turn, which is around the middle. */
export function cornersOf({ x, y, width, height, turn }: FloorBox): readonly Point[] {
  const angle = (turn * Math.PI) / 180;
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const middle = { x: x + width / 2, y: y + height / 2 };
  return [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ].map(([sx = 0, sy = 0]) => {
    const [dx, dy] = [(sx * width) / 2, (sy * height) / 2];
    return { x: middle.x + dx * cos - dy * sin, y: middle.y + dx * sin + dy * cos };
  });
}

/** Rounding of the sine must not turn two seats that touch into two that overlap. */
const TOUCHING = 1e-6;

/** Whether two items cover the same ground. Two rectangles are apart when a line along one of their sides separates them. */
export function overlap(a: FloorBox, b: FloorBox): boolean {
  const [ca, cb] = [cornersOf(a), cornersOf(b)];
  const directions = [a.turn, a.turn + 90, b.turn, b.turn + 90].map((degrees) => (degrees * Math.PI) / 180);
  return directions.every((angle) => {
    const along = ({ x, y }: Point) => x * Math.cos(angle) + y * Math.sin(angle);
    const [as, bs] = [ca.map(along), cb.map(along)];
    return Math.max(...as) > Math.min(...bs) + TOUCHING && Math.max(...bs) > Math.min(...as) + TOUCHING;
  });
}

export const sameName = (name: string) => name.toLocaleLowerCase("en");

/** Shape and sense of a plan from outside, before anything is written. The error names what to move. */
export function checkFloorPlan(input: unknown): Outcome<ReadFloorPlanInput> {
  const parsed = FloorPlanInputSchema.safeParse(input);
  if (!parsed.success) {
    const [issue] = parsed.error.issues;
    const [list, index] = issue?.path ?? [];
    const where = typeof index === "number" ? ` (${String(list)}, number ${index + 1})` : "";
    return { ok: false, error: `${issue?.message ?? "That plan is not readable."}${where}` };
  }
  const plan = parsed.data;
  const drawn = [...plan.items.map((i) => ({ ...i, called: i.name })), ...plan.marks.map((m) => ({ ...m, called: m.label }))];
  const outside = drawn.find((b) =>
    cornersOf(b).some((c) => c.x < -TOUCHING || c.y < -TOUCHING || c.x > plan.width + TOUCHING || c.y > plan.height + TOUCHING)
  );
  if (outside) return { ok: false, error: `${outside.called} reaches outside the plan, which is ${plan.width} by ${plan.height}.` };

  const names = plan.items.map((i) => sameName(i.name));
  const twice = plan.items.find((_, i) => names.indexOf(names[i] ?? "") !== i);
  if (twice) return { ok: false, error: `Two are called ${twice.name}. Give each its own name.` };

  for (const [i, a] of plan.items.entries()) {
    const b = plan.items.slice(i + 1).find((other) => overlap(a, other));
    if (b) return { ok: false, error: `${a.name} and ${b.name} overlap. Move one of them.` };
  }
  return { ok: true, value: plan };
}

/** The item already on the plan that each new one stands for, or null for one that has to be made. */
export function matchItems<T extends Pick<FloorItem, "id" | "name">>(current: readonly T[], next: readonly { readonly id?: string; readonly name: string }[]): Outcome<readonly (T | null)[]> {
  const byId = new Map(current.map((i) => [i.id, i]));
  const named = new Set(next.flatMap((i) => (i.id === undefined ? [] : [i.id])));
  const byName = new Map(current.filter((i) => !named.has(i.id)).map((i) => [sameName(i.name), i]));

  const unknown = next.find((i) => i.id !== undefined && !byId.has(i.id));
  if (unknown) return { ok: false, error: `${unknown.name} has an id that is not on this plan. Leave the id out for a new one.` };
  if (named.size !== next.filter((i) => i.id !== undefined).length) return { ok: false, error: "Two have the same id." };
  return { ok: true, value: next.map((i) => (i.id === undefined ? byName.get(sameName(i.name)) : byId.get(i.id)) ?? null) };
}
