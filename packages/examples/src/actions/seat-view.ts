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
  venues: { id: string; name: string }[];
  /** The first of them, or the one asked for: another one is read when somebody picks it. */
  venue: VenueView;
}

/** Δt keeps no prices, so what a seat costs is in the shape its example is built from. */
function priceOf(venue: string, section: string): number | null {
  const flight = FLIGHTS.find((f) => f.name === venue);
  if (flight) return flight.cabins.find((c) => c.name === section)?.price ?? null;
  if (venue === theater.NAME) return theater.SECTIONS.find((s) => s.name === section)?.price ?? null;
  return SCREENS.find((s) => venue.endsWith(s.film))?.price ?? null;
}

const seatOf = ({ id, name, capacity, bufferAfter }: Resource): SeatInfo => ({
  id,
  name: name ?? id,
  capacity,
  bufferMinutes: (bufferAfter ?? 0) / 60_000,
});

/** A venue's seats by section. One without sections is a section by itself. */
function sectionsOf(venue: Resource, all: readonly Resource[]): SeatSection[] {
  const section = ({ id, name }: Resource, seats: readonly Resource[]): SeatSection => ({
    id,
    name: name ?? "",
    price: priceOf(venue.name ?? "", name ?? ""),
    seats: seats.map(seatOf),
  });
  const under = (id: string) => all.filter((r) => r.parentId === id);
  const children = under(venue.id);
  const sections = children.map((c) => section(c, under(c.id))).filter((s) => s.seats.length > 0);
  return sections.length > 0 ? sections : [section(venue, children)];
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

/** The first view of a seat booking page, once its venues are there. */
export async function readSeats(venueIds: string[], asked: AskedTime | null): Promise<SeatView> {
  const all = await dt.resources.get();
  const first = venueIds.find((id) => id === asked?.on) ?? venueIds[0];
  return {
    asked,
    venues: venueIds.map((id) => ({ id, name: all.find((r) => r.id === id)?.name ?? "Venue" })),
    venue: await venueFrom(all, first, aroundDay(asked?.at)),
  };
}
