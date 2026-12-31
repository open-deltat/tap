"use server";

import type { AvailabilitySlot, Resource } from "@open-deltat/client";
import { FLIGHTS } from "../examples/airline/structure";
import { SCREENS } from "../examples/cinema/structure";
import * as theater from "../examples/theater/structure";
import type { AskedTime } from "../lib/asked-time";
import { dt } from "../lib/deltat";
import { allSeatIds, type SeatInfo, type SeatSection } from "../lib/seat-sections";
import { aroundDay } from "../lib/today";
import { getAvailability } from "./availability";
import { getSeatState, type SeatStateMaps } from "./seat-state";

export interface VenueView {
  id: string;
  name: string;
  sections: SeatSection[];
  /** What the showtimes and the seats below were read for. */
  span: AvailabilitySlot;
  showtimes: AvailabilitySlot[];
  seats: SeatStateMaps;
}

export interface SeatView {
  asked: AskedTime | null;
  /** How many days can be picked, the first of them the one `from` is in. */
  days: number;
  from: number;
  venues: { id: string; name: string }[];
  /** The first of them, or the one asked for: another one is read when somebody picks it. */
  venue: VenueView;
}

/**
 * A venue's sections from the shape its example is built from: Δt keeps no prices and answers in no
 * fixed order. A screen has no sections and is one by itself.
 */
function sectionsBuilt(venue: string): { name: string; price: number }[] {
  const flight = FLIGHTS.find((f) => f.name === venue);
  if (flight) return flight.cabins;
  if (venue === theater.NAME) return theater.SECTIONS;
  return SCREENS.filter((s) => venue.endsWith(s.film)).map(({ price }) => ({ name: venue, price }));
}

const seatOf = ({ id, name, capacity, bufferAfter }: Resource): SeatInfo => ({
  id,
  name: name ?? id,
  capacity,
  bufferMinutes: (bufferAfter ?? 0) / 60_000,
});

/** A venue's seats by section. */
function sectionsOf(venue: Resource, all: readonly Resource[]): SeatSection[] {
  const under = (id: string) => all.filter((r) => r.parentId === id);
  const rows = [venue, ...under(venue.id)];
  return sectionsBuilt(venue.name ?? "").flatMap(({ name, price }): SeatSection[] => {
    const row = rows.find((r) => r.name === name);
    return row ? [{ id: row.id, name, price, seats: under(row.id).map(seatOf) }] : [];
  });
}

async function venueFrom(all: readonly Resource[], id: string, span: AvailabilitySlot): Promise<VenueView> {
  const venue = all.find((r) => r.id === id);
  if (!venue) throw new Error("This venue is gone. Reload the page.");
  const sections = sectionsOf(venue, all);
  const [showtimes, seats] = await Promise.all([
    getAvailability(id, span.start, span.end),
    getSeatState(allSeatIds(sections), span.start, span.end),
  ]);
  return { id, name: venue.name ?? "Venue", sections, span, showtimes, seats };
}

export async function readVenue(id: string, span: AvailabilitySlot): Promise<VenueView> {
  return venueFrom(await dt.resources.get(), id, span);
}

/** The first view of a seat booking page, once its venues are there. All the days that can be picked are read at once. */
export async function readSeats(venueIds: string[], asked: AskedTime | null, days = 1): Promise<SeatView> {
  const all = await dt.resources.get();
  const first = venueIds.find((id) => id === asked?.on) ?? venueIds[0];
  const from = Math.max(Date.now(), asked?.at ?? 0);
  return {
    asked,
    days,
    from,
    venues: venueIds.map((id) => ({ id, name: all.find((r) => r.id === id)?.name ?? "Venue" })),
    // One day more, because the last show of the last day ends after its midnight.
    venue: await venueFrom(all, first, aroundDay(from, days + 1)),
  };
}
