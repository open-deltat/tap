import type { FloorPlanArg } from "./floor-plan-mcp";
import * as cinema from "../examples/cinema/structure";
import * as restaurant from "../examples/restaurant/structure";

// The restaurant and the cinema of the examples as floor plans, drawn from the same structure the
// examples are seeded from. The modelling guide offers them as calls to copy.

type TableBox = Pick<NonNullable<FloorPlanArg["tables_or_seats"]>[number], "shape" | "width" | "height">;

/** In units of 25 cm: round for a few people, a long table for more. */
const tableFor = (people: number): TableBox =>
  people <= 2 ? { shape: "round", width: 3, height: 3 } : people <= 4 ? { shape: "round", width: 4, height: 4 } : { shape: "rect", width: people, height: 4 };

const MARGIN = 2;
const GAP = 2;
/** A room's name, its tables, and the way through to the next room. */
const ROOM_HEIGHT = 9;

/** Each room a row of tables under its name, and stools along the bar. */
export function restaurantPlan(): FloorPlanArg {
  const rooms = restaurant.SECTIONS.map((room, r) => {
    const y = MARGIN + r * ROOM_HEIGHT;
    const boxes = room.tables.map((t) => tableFor(t.maxGuests));
    const tables = room.tables.map((t, i) => ({
      name: t.name,
      people: t.maxGuests,
      ...tableFor(t.maxGuests),
      x: MARGIN + boxes.slice(0, i).reduce((sum, b) => sum + b.width + GAP, 0),
      y: y + 2,
    }));
    return { label: { text: room.name, x: MARGIN, y, width: 12, height: 1 }, tables };
  });
  const barY = MARGIN + rooms.length * ROOM_HEIGHT;
  const tables = rooms.flatMap((r) => r.tables);
  // B1, B2 and so on: a whole word would be too small to read on a stool.
  const stools = { name: restaurant.BAR.name.charAt(0), seats: restaurant.BAR.capacity, x: MARGIN, y: barY + 2, size: 2 };
  return {
    width: Math.max(...tables.map((t) => t.x + t.width)) + MARGIN,
    height: barY + 4 + MARGIN,
    tables_or_seats: tables,
    rows: [stools],
    labels: [...rooms.map((r) => r.label), { text: restaurant.BAR.name, x: MARGIN, y: barY, width: stools.seats * stools.size, height: 2 }],
  };
}

/** One screen: every row written once, the front row nearest the screen. */
export function screenPlan(): FloorPlanArg {
  const across = cinema.SEAT_NUMBERS.length;
  return {
    width: across + 2 * MARGIN,
    height: cinema.SEAT_ROWS.length + 2 * MARGIN + 1,
    rows: cinema.SEAT_ROWS.map((name, i) => ({ name, seats: across, x: MARGIN, y: MARGIN + 1 + i })),
    labels: [{ text: "Screen", x: MARGIN, y: 0, width: across, height: 1 }],
  };
}
