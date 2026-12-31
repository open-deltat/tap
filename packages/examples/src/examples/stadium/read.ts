"use server";

import { z } from "zod";
import type { Booking } from "@open-deltat/client";
import { findRootByName, startOfLocalDay } from "../../actions/seed-helpers";
import type { Asked } from "../../lib/asked";
import { dt } from "../../lib/deltat";
import { getSessionId, recordMine } from "../../lib/session";
import { listBookings } from "../../lib/session-bookings";
import { spendDemo } from "../../lib/spend-demo";
import { aroundDay } from "../../lib/today";
import { SECTIONS } from "./bowl";
import { bookedCells, packCells } from "./seat-states";
import { fillShow, seedStadium } from "./seed";
import { sellSeats, type Sale } from "./sell";
import { MAX_SEATS, NAME, sectionName, TIERS } from "./structure";

// Everything the stadium needs, in one trip each: Next answers a page's server actions one after
// another, so a page that asks five questions waits five times. Seats travel as packed numbers, not
// as bookings: a page showing 92 stands has no use for 92 lists of ids, labels and times.

export interface Show {
  start: number;
  end: number;
}

export interface Stand {
  id: string;
  name: string;
}

/** Who sits where at one show. */
export interface ShowSeats {
  /** When the show begins. Null: there is none, and no seats either. */
  start: number | null;
  /** By stand, in the order of SECTIONS, as packCells writes them. A stand that isn't there yet is null. */
  seats: ({ taken: number[]; mine: number[] } | null)[];
}

/** What the page opens with: every show the visitor's day can have, and the seats of one of them. */
export interface OpenStadium extends ShowSeats {
  /** The moment the address asked for. */
  askedAt: number | null;
  rootId: string;
  shows: Show[];
  /** In the order of SECTIONS. */
  stands: (Stand | null)[];
}

export async function readStadium(asked: Pick<Asked, "at">): Promise<OpenStadium> {
  const [rootId] = await seedStadium();
  const at = asked.at ?? Date.now();
  const around = aroundDay(at);
  const [stands, programme] = await Promise.all([findStands(rootId), readProgramme(rootId)]);
  const shows = programme.filter((s) => s.start >= around.start && s.start < around.end);
  // The first show of the day here. Where the visitor's day has another one, the page asks for that.
  const today = shows.filter((s) => s.start >= startOfLocalDay(at));
  const show = today.find((s) => s.start === asked.at) ?? today[0] ?? null;
  return { askedAt: asked.at, rootId, shows, stands, ...(await seatsAt(stands, show)) };
}

export async function readSeats(start: number): Promise<ShowSeats> {
  const { stands, show } = await findShow(z.number().int().parse(start));
  return seatsAt(stands, show);
}

const SeatsToBook = z.object({
  start: z.number().int(),
  section: z.number().int().min(0).max(SECTIONS.length - 1),
  cells: z.array(z.number().int().min(0)).min(1).max(MAX_SEATS),
});

export async function bookSeats(input: z.infer<typeof SeatsToBook>): Promise<Sale> {
  const { start, section: index, cells } = SeatsToBook.parse(input);
  await spendDemo(cells.length);
  const section = SECTIONS[index];
  const { stands, show } = await findShow(start);
  const stand = stands[index];
  if (!stand || !show || cells.some((cell) => cell >= section.capacity)) throw new Error("There is no such seat.");
  const sale = await sellSeats(section, stand, show, cells);
  if (sale.kind === "sold") await recordMine(sale.bookings);
  return sale;
}

async function findShow(start: number): Promise<{ stands: (Stand | null)[]; show: Show | null }> {
  const rootId = await findRootByName(NAME);
  if (!rootId) throw new Error("The stadium is gone. Reload the page.");
  const [stands, programme] = await Promise.all([findStands(rootId), readProgramme(rootId)]);
  return { stands, show: programme.find((s) => s.start === start) ?? null };
}

/** Every show there is, in order. */
async function readProgramme(rootId: string): Promise<Show[]> {
  const rules = await dt.rules.get(rootId);
  return rules.flatMap(({ start, end, blocking }) => (blocking ? [] : [{ start, end }])).sort((a, b) => a.start - b.start);
}

async function findStands(rootId: string): Promise<(Stand | null)[]> {
  const idAt = new Map((await dt.resources.get()).map((r) => [`${r.parentId}/${r.name}`, r.id]));
  return SECTIONS.map(({ ring, idx }) => {
    const name = sectionName(ring, idx);
    const id = idAt.get(`${idAt.get(`${rootId}/${TIERS[ring].name}`)}/${name}`);
    return id ? { id, name } : null;
  });
}

async function seatsAt(stands: readonly (Stand | null)[], show: Show | null): Promise<ShowSeats> {
  if (!show) return { start: null, seats: [] };
  // Outside of a page there is no visitor: the tests read like this.
  const [bookings, visitor] = await Promise.all([bookingsAt(stands, show), getSessionId().catch(() => null)]);
  const own = new Set(visitor ? listBookings(visitor).map((t) => t.booking.id) : []);
  const seats = SECTIONS.map((section, i) => {
    const stand = stands[i];
    if (!stand) return null;
    const cells = [...bookedCells(section, bookings[stand.id] ?? [])];
    const those = (mine: boolean) => packCells(cells.filter(([, id]) => own.has(id) === mine).map(([cell]) => cell));
    return { taken: those(false), mine: those(true) };
  });
  return { start: show.start, seats };
}

/** The bookings of a show. Whoever opens one of these days first finds it empty, and its crowd comes then. */
async function bookingsAt(stands: readonly (Stand | null)[], show: Show): Promise<Record<string, Booking[]>> {
  const read = () => dt.bookings.getMany(stands.flatMap((s) => (s ? [s.id] : [])), show);
  const booked = await read();
  const around = aroundDay();
  const isNear = show.start >= around.start && show.start < around.end;
  if (!isNear || Object.values(booked).some((b) => b.length > 0)) return booked;
  await fillShow(stands, show);
  return read();
}
