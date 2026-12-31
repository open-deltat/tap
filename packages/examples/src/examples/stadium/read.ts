"use server";

import { z } from "zod";
import { dt } from "../../lib/deltat";
import { getSessionId } from "../../lib/session";
import { listBookings } from "../../lib/session-bookings";
import { getResources } from "../../actions/resources";
import { SECTIONS } from "./bowl";
import { seedStadium } from "./seed";
import { bookedCells, type StandSeats } from "./seat-states";

// Everything the stadium needs, in one trip each: Next answers a page's server actions one after
// another, so a page that asks five questions waits five times. Seats travel as their numbers, not
// as bookings: a page showing 92 stands has no use for 92 lists of ids, labels and times.

export interface Show {
  start: number;
  end: number;
}

export interface Stand {
  id: string;
  name: string;
}

/** Both lists follow the order of SECTIONS. A stand that isn't there yet is null. */
export interface OpenStadium {
  rootId: string;
  shows: Show[];
  stands: (Stand | null)[];
  seats: (StandSeats | null)[];
}

const Moment = z.number().int().nonnegative();

export async function openStadium(dayStart: number): Promise<OpenStadium> {
  const from = Moment.parse(dayStart);
  const [rootId] = await seedStadium();
  const [stands, slots] = await Promise.all([findStands(), dt.availability.get({ resourceId: rootId, start: from, end: from + 86_400_000 })]);
  const shows = slots.map(({ start, end }) => ({ start, end }));
  return { rootId, shows, stands, seats: shows[0] ? await seatsOf(stands, shows[0]) : stands.map(() => null) };
}

export async function readSeats(show: Show): Promise<(StandSeats | null)[]> {
  return seatsOf(await findStands(), z.object({ start: Moment, end: Moment }).parse(show));
}

async function findStands(): Promise<(Stand | null)[]> {
  const found = new Map((await getResources()).flatMap((r) => (r.section ? [[`${r.section.ring}/${r.section.idx}`, { id: r.id, name: r.name ?? "" }]] : [])));
  return SECTIONS.map((s) => found.get(`${s.ring}/${s.idx}`) ?? null);
}

async function seatsOf(stands: readonly (Stand | null)[], show: Show): Promise<(StandSeats | null)[]> {
  const [bookings, visitor] = await Promise.all([dt.bookings.getMany(stands.flatMap((s) => (s ? [s.id] : []))), getSessionId()]);
  const own = new Set(visitor ? listBookings(visitor).map((t) => t.booking.id) : []);
  return SECTIONS.map((section, i) => {
    const stand = stands[i];
    if (!stand) return null;
    const during = (bookings[stand.id] ?? []).filter((b) => b.start < show.end && b.end > show.start);
    const cells = [...bookedCells(section, during)];
    return { taken: cells.filter(([, id]) => !own.has(id)).map(([cell]) => cell), mine: cells.filter(([, id]) => own.has(id)).map(([cell]) => cell) };
  });
}
