import { z } from "zod";
import {
  FLOOR_SHAPES,
  MAX_FLOOR_ITEMS,
  MAX_FLOOR_MARKS,
  MAX_FLOOR_SIDE,
  MIN_FLOOR_SIDE,
  TURN_STEP,
  type FloorItem,
  type FloorMark,
  type FloorPlan,
  type FloorPlanInput,
} from "./floor-plan";

// A floor plan in the words an assistant writes and reads: prices in whole currency, and rows of
// seats written once. What it sends becomes the same FloorPlanInput the editor on the dashboard
// saves, and is checked there; the limits here only keep a message small.

const Position = {
  x: z.number().describe("Left edge, in grid units from the left"),
  y: z.number().describe("Top edge, in grid units from the top"),
};
const Turned = z.number().optional().describe(`Degrees clockwise around its middle, in steps of ${TURN_STEP}. Defaults to 0`);
const Shape = z.enum(FLOOR_SHAPES).optional().describe("rect or round. Defaults to rect");

const Item = z.strictObject({
  id: z.string().max(64).optional().describe("From get_floor_plan. Needed only to rename one; otherwise the name says which it is"),
  name: z.string().max(80).describe('What people pick, unique on the plan, e.g. "Table 4" or "A12"'),
  people: z.number().optional().describe("How many people it is for. Defaults to 1"),
  price: z.number().nullable().optional().describe("For one booking of it, e.g. 12.5. Leave out for the calendar's own price; 0 is free"),
  shape: Shape,
  ...Position,
  width: z.number().describe("In grid units"),
  height: z.number().describe("In grid units"),
  turn: Turned,
});

const Row = z.strictObject({
  name: z.string().max(80).describe('Goes before each number: row "A" with 8 seats gives A1 to A8'),
  seats: z.number().int().min(1).max(MAX_FLOOR_ITEMS).describe("How many seats, from left to right"),
  first_number: z.number().int().min(0).max(9_999).optional().describe("The leftmost seat's number. Defaults to 1"),
  ...Position,
  size: z.number().optional().describe("Width and height of each seat, in grid units. Defaults to 1"),
  step: z.number().optional().describe("Units from one seat's left edge to the next one's. Defaults to size"),
  people: z.number().optional(),
  price: z.number().nullable().optional().describe("For one seat. Leave out for the calendar's own price"),
});

const Label = z.strictObject({
  text: z.string().max(80).describe('Drawn, never booked: "Stage", "Screen", "Bar", "Patio", "Door"'),
  shape: Shape,
  ...Position,
  width: z.number(),
  height: z.number(),
  turn: Turned,
});

export const FloorPlanArg = z
  .strictObject({
    width: z.number().describe(`Of the whole plan, in grid units, ${MIN_FLOOR_SIDE} to ${MAX_FLOOR_SIDE}`),
    height: z.number().describe(`Of the whole plan, in grid units, ${MIN_FLOOR_SIDE} to ${MAX_FLOOR_SIDE}`),
    tables_or_seats: z.array(Item).max(MAX_FLOOR_ITEMS).optional(),
    rows: z.array(Row).max(MAX_FLOOR_ITEMS).optional().describe("Straight rows of seats, written once instead of seat by seat"),
    labels: z.array(Label).max(MAX_FLOOR_MARKS).optional(),
    revision: z.number().optional().describe("From get_floor_plan. Required when the calendar already has a plan, so a change someone else just made is not lost"),
  })
  .describe(
    `What can be picked and where it stands, seen from above. Everything sits on a grid of whole units (25 cm is a good unit for a restaurant, one seat for a cinema). Nothing that can be booked may overlap or reach outside. At most ${MAX_FLOOR_ITEMS} tables or seats`
  );
export type FloorPlanArg = z.infer<typeof FloorPlanArg>;

const toCents = (price: number | null | undefined) => (price == null ? null : Math.round(price * 100));

export function toFloorPlanInput(plan: FloorPlanArg): FloorPlanInput {
  const seats = (plan.rows ?? []).flatMap((row) => {
    const size = row.size ?? 1;
    return Array.from({ length: row.seats }, (_, i) => ({
      name: `${row.name}${(row.first_number ?? 1) + i}`,
      people: row.people,
      priceCents: toCents(row.price),
      x: row.x + i * (row.step ?? size),
      y: row.y,
      width: size,
      height: size,
    }));
  });
  return {
    width: plan.width,
    height: plan.height,
    items: [...(plan.tables_or_seats ?? []).map(({ price, ...item }) => ({ ...item, priceCents: toCents(price) })), ...seats],
    marks: (plan.labels ?? []).map(({ text, ...mark }) => ({ ...mark, label: text })),
    revision: plan.revision,
  };
}

const boxOf = ({ shape, x, y, width, height, turn }: FloorItem | FloorMark) => ({ shape, x, y, width, height, turn });

/** The plan as set_floor_plan takes it back, so it can be changed and sent again. */
export const describeFloorPlan = (plan: FloorPlan): FloorPlanArg => ({
  width: plan.width,
  height: plan.height,
  tables_or_seats: plan.items.map((i) => ({
    id: i.id,
    name: i.name,
    people: i.people,
    price: i.priceCents === null ? null : i.priceCents / 100,
    ...boxOf(i),
  })),
  labels: plan.marks.map((m) => ({ text: m.label, ...boxOf(m) })),
  revision: plan.revision,
});
