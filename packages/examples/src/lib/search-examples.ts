import type { DeltaT } from "@open-deltat/client";
import * as appointments from "../examples/availability/structure";
import * as cinema from "../examples/cinema/structure";
import type { ExampleId } from "../examples/config";
import * as restaurant from "../examples/restaurant/structure";
import * as theater from "../examples/theater/structure";
import { windowsIn, type SearchQuery } from "./calendar-search";
import { freeTime, type Shape } from "./free-time";
import { kindMatches, type ListingKind } from "./listings";
import { covered } from "./offered-times";
import { sliceIntoSlots, slotReadStart, type Slot } from "./slots";

// The examples of this site, for a search page that has nothing real to show yet. Their free times are
// read from deltat like everybody's, and what a visitor books there is cancelled again by itself
// (session-bookings.ts), so they can be tried.
//
// They are nobody's business: they have no address, so no distance either, and come up wherever
// somebody looks. They are not in the registry, which keeps them out of the published listings
// (network-publish.ts) and away from assistants (search-mcp.ts). Whoever shows them marks them.

const MINUTE = 60_000;

interface Spot extends Shape {
  readonly people: number;
}

/** Something with a timetable of its own: a calendar, a dining room, one cinema screen. */
interface Room {
  readonly shape: Shape;
  /** The tables or seats in it. Empty where the room itself is booked. */
  readonly spots: readonly Spot[];
}

interface Example {
  readonly name: string;
  readonly kind: ListingKind;
  readonly slotMinutes: number;
  /** From one start to the next, as its page offers them. */
  readonly stepMinutes: number;
  /** The lowest price of one booking, in the dollars its page shows. null is free of charge. */
  readonly dollars: number | null;
  /** Several seats make room for a group. A table has to be large enough by itself. */
  readonly together: boolean;
  readonly rooms: (dt: DeltaT, ids: readonly string[]) => Promise<Room[]>;
}

const childrenOf = (dt: DeltaT, ids: readonly string[]) => Promise.all(ids.map((parentId) => dt.resources.get({ parentId })));
const oneSeat = (shape: Shape): Spot => ({ ...shape, people: 1 });

async function shapesAt(dt: DeltaT, ids: readonly string[]): Promise<Shape[]> {
  return (await Promise.all(ids.map((id) => dt.resources.find(id)))).flatMap((r) => (r ? [r] : []));
}

const guestsAt = new Map(restaurant.SECTIONS.flatMap((s) => s.tables).map((t) => [t.name, t.maxGuests]));

const EXAMPLES = {
  restaurant: {
    name: restaurant.NAME,
    kind: "food/restaurant-table",
    slotMinutes: restaurant.SEATING_MINUTES,
    stepMinutes: 30,
    dollars: null,
    together: false,
    rooms: async (dt, ids) => {
      const sections = (await childrenOf(dt, ids)).flat();
      const tables = (await childrenOf(dt, sections.map((s) => s.id))).flat();
      const spots = tables.flatMap((t): Spot[] => {
        const people = guestsAt.get(t.name ?? "");
        return people === undefined ? [] : [{ ...t, people }];
      });
      return (await shapesAt(dt, ids)).map((shape) => ({ shape, spots }));
    },
  },
  cinema: {
    name: cinema.NAME,
    kind: "culture/cinema-seat",
    slotMinutes: cinema.RUNTIME,
    stepMinutes: cinema.RUNTIME,
    dollars: Math.min(...cinema.SCREENS.map((s) => s.price)),
    together: true,
    rooms: async (dt, ids) => {
      const [screens, seats] = [await shapesAt(dt, ids), await childrenOf(dt, ids)];
      return screens.map((shape) => ({ shape, spots: (seats[ids.indexOf(shape.id)] ?? []).map(oneSeat) }));
    },
  },
  theater: {
    name: theater.NAME,
    kind: "culture/theatre-seat",
    slotMinutes: theater.SHOW_MINUTES,
    stepMinutes: theater.SHOW_MINUTES,
    dollars: Math.min(...theater.SECTIONS.map((s) => s.price)),
    together: true,
    rooms: async (dt, ids) => {
      const sections = (await childrenOf(dt, ids)).flat();
      const seats = (await childrenOf(dt, sections.map((s) => s.id))).flat().map(oneSeat);
      return (await shapesAt(dt, ids)).map((shape) => ({ shape, spots: seats }));
    },
  },
  availability: {
    name: appointments.NAME,
    kind: "health/doctor",
    slotMinutes: appointments.SLOT_MINUTES,
    stepMinutes: appointments.SLOT_MINUTES,
    dollars: null,
    together: false,
    rooms: async (dt, ids) => (await shapesAt(dt, ids)).map((shape) => ({ shape, spots: [] })),
  },
} as const satisfies Partial<Record<ExampleId, Example>>;

/** The examples that are one kind of place on the search's list, and cancel what a visitor books. */
export type SearchExampleId = keyof typeof EXAMPLES;
const IDS = Object.keys(EXAMPLES) as SearchExampleId[];

export interface ExampleTime extends Slot {
  /** The room or screen it is in, which its page needs to open there (asked-time.ts). */
  readonly on: string;
}

export interface ExampleHit {
  readonly id: SearchExampleId;
  readonly name: string;
  readonly kind: ListingKind;
  readonly slotMinutes: number;
  readonly priceCents: number | null;
  readonly currency: "USD";
  /** Every free time in the window, soonest first. Never empty. */
  readonly times: readonly ExampleTime[];
}

export interface ExampleDeps {
  /** The tenant of the examples, never the one of people's calendars. */
  readonly dt: DeltaT;
  /** The calendars an example is made of, set up if need be. null for one this site does not show. */
  readonly idsOf: (id: SearchExampleId) => Promise<readonly string[] | null>;
  readonly now: () => number;
}

function fits({ spots, shape }: Room, time: Slot, people: number, together: boolean, free: Readonly<Record<string, readonly Slot[]>>): boolean {
  if (spots.length === 0) return covered(free[shape.id], time);
  const left = spots.filter((s) => covered(free[s.id], time)).map((s) => s.people);
  return together ? left.reduce((sum, n) => sum + n, 0) >= people : left.some((n) => n >= people);
}

async function hitOf(deps: ExampleDeps, id: SearchExampleId, windows: readonly Slot[], people: number, now: number): Promise<ExampleHit[]> {
  const ids = await deps.idsOf(id);
  if (!ids) return [];
  const { name, kind, slotMinutes, stepMinutes, dollars, together, rooms: roomsOf }: Example = EXAMPLES[id];
  const rooms = await roomsOf(deps.dt, ids);
  const [from, to] = [Math.max(now, Math.min(...windows.map((w) => w.start))), Math.max(...windows.map((w) => w.end))];
  if (rooms.length === 0 || to <= from) return [];
  // Read from where its page reads, so that the times are the ones offered there.
  const free = await freeTime(deps.dt, rooms.flatMap((r) => [r.shape, ...r.spots]), { start: slotReadStart(from), end: to }, now);
  const times = rooms.flatMap((room) =>
    sliceIntoSlots(free[room.shape.id] ?? [], slotMinutes * MINUTE, from, (stepMinutes - slotMinutes) * MINUTE)
      .filter((t) => windows.some((w) => t.start >= w.start && t.end <= w.end) && fits(room, t, people, together, free))
      .map((t): ExampleTime => ({ ...t, on: room.shape.id }))
  );
  // Two screens may begin at the same time: one of them is enough to try it.
  const soonest = [...new Map(times.toReversed().map((t) => [t.start, t])).values()].sort((a, b) => a.start - b.start);
  return soonest.length > 0 ? [{ id, name, kind, slotMinutes, priceCents: dollars === null ? null : dollars * 100, currency: "USD", times: soonest }] : [];
}

/**
 * The examples that answer this question, by the clock in `timeZone`: without an address, they have no
 * clock of their own. Where they cannot be read there are none, because they only stand in.
 */
export async function searchExamples(deps: ExampleDeps, query: SearchQuery, timeZone: string): Promise<ExampleHit[]> {
  const now = deps.now();
  const windows = windowsIn(timeZone, query, now);
  const asked = IDS.filter((id) => {
    const { kind, dollars }: Example = EXAMPLES[id];
    return (query.kind === null || kindMatches(kind, query.kind)) && (query.maxPriceCents === null || (dollars ?? 0) * 100 <= query.maxPriceCents);
  });
  const found = await Promise.all(
    asked.map((id) =>
      hitOf(deps, id, windows, query.people ?? 1, now).catch((err: unknown) => {
        console.error(`the example ${id} could not be read for search:`, err);
        return [];
      })
    )
  );
  return found.flat();
}
