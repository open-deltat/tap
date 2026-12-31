import { largestParty, seatsAt, tablesFor } from "../../lib/party";
import type { AvailabilitySlot } from "../../lib/schemas";
import type { Bar, Places, Service, Table } from "./read";
import { SEATING_MINUTES, STEP_MINUTES, TABLES_TOGETHER } from "./structure";

const SEATING_MS = SEATING_MINUTES * 60_000;
const STEP_MS = STEP_MINUTES * 60_000;

export interface Seating extends AvailabilitySlot {
  /** Tables nobody has for all of it, the smallest first. */
  readonly free: readonly Table[];
  /** Tables that somebody else is booking right now. */
  readonly held: readonly Table[];
  /** Seats at the bar: the free ones, and those somebody else is booking right now. */
  readonly stools: number;
  readonly stoolsHeld: number;
  /** Of the tables, from 0 to 1. */
  readonly taken: number;
}

/** Every time a table or a seat at the bar can be had in these opening hours. */
export function seatingsOf(hours: readonly AvailabilitySlot[], tables: readonly Table[], bar: Bar | null, service: Pick<Service, "tables" | "bar">): Seating[] {
  const bySize = [...tables].sort((a, b) => a.maxGuests - b.maxGuests);
  return hours.flatMap((open) => {
    const count = Math.max(0, Math.floor((open.end - open.start - SEATING_MS) / STEP_MS) + 1);
    return Array.from({ length: count }, (_, i) => {
      const start = open.start + i * STEP_MS;
      const end = start + SEATING_MS;
      const isIn = (spans: readonly AvailabilitySlot[] | undefined) => spans?.some((s) => s.start <= start && s.end >= end) ?? false;
      const free = bySize.filter((t) => isIn(service.tables[t.id]?.free));
      const held = bySize.filter((t) => !free.includes(t) && isIn(service.tables[t.id]?.unlessHeld));
      const stoolsWithout = (taken: readonly Places[]) => (bar ? stoolsFreeAt({ start, end }, bar, taken) : 0);
      const stools = stoolsWithout([...service.bar.booked, ...service.bar.held]);
      return { start, end, free, held, stools, stoolsHeld: stoolsWithout(service.bar.booked) - stools, taken: bySize.length === 0 ? 0 : 1 - free.length / bySize.length };
    });
  });
}

/** Seats at the bar nobody has at any moment of it. Each is reset like a table. */
export function stoolsFreeAt({ start, end }: AvailabilitySlot, { capacity, bufferMinutes }: Bar, taken: readonly Places[]): number {
  const reset = bufferMinutes * 60_000;
  const others = taken.filter((b) => b.start < end + reset && b.end + reset > start);
  // Most are taken either right away or when somebody else sits down.
  const moments = [start, ...others.map((b) => b.start).filter((at) => at > start)];
  const takenAt = (at: number) => others.filter((b) => b.start <= at && b.end + reset > at).reduce((sum, b) => sum + b.places, 0);
  return Math.max(0, capacity - Math.max(...moments.map(takenAt)));
}

export const fitting = (seating: Seating, guests: number): readonly Table[] => seating.free.filter((t) => t.maxGuests >= guests);

const seatsFor = (tables: readonly Table[]) => tables.map((table) => ({ table, people: table.maxGuests }));
export const seatsAtTables = (tables: readonly Table[]): number => seatsAt(seatsFor(tables));

/** The most guests who can book at once. */
export const largestGroup = (tables: readonly Table[], most = TABLES_TOGETHER): number => largestParty(seatsFor(tables), most);

export interface Group {
  readonly picked: readonly Table[];
  /** What they still need to seat everybody. */
  readonly more: readonly Table[];
}

/** The picked tables with those that are still missing, or null when so many guests cannot sit that way. */
export function groupWith(guests: number, picked: readonly Table[], free: readonly Table[], most = TABLES_TOGETHER): Group | null {
  if (picked.length > most) return null;
  const missing = guests - seatsAtTables(picked);
  if (missing <= 0) return { picked, more: [] };
  const more = tablesFor(missing, seatsFor(free.filter((t) => !picked.includes(t))), most - picked.length);
  return more && { picked, more: more.map((m) => m.table) };
}

/** The same, but gives up the first picks until it works. With one table each, a second pick replaces the first. */
export function groupWithLast(guests: number, picked: readonly Table[], free: readonly Table[], most = TABLES_TOGETHER): Group | null {
  return groupWith(guests, picked, free, most) ?? (picked.length > 0 ? groupWithLast(guests, picked.slice(1), free, most) : null);
}

/** Tables for all of them, or enough seats at the bar. */
export const hasRoom = (seating: Seating, guests: number): boolean => groupWith(guests, [], seating.free) !== null || seating.stools >= guests;

/** The closest to `at` first. */
export const closest = <T extends { readonly start: number }>(all: readonly T[], at: number): T[] => all.toSorted((a, b) => Math.abs(a.start - at) - Math.abs(b.start - at));

/** Those with room for this many that have not begun, the closest to `at` first. */
export const openNear = (seatings: readonly Seating[], guests: number, at: number, now: number): Seating[] =>
  closest(seatings.filter((s) => s.start > now && hasRoom(s, guests)), at);

/** How full a whole day is, from 0 to 1. */
export const busynessOf = (seatings: readonly Seating[]): number => (seatings.length === 0 ? 0 : seatings.reduce((sum, s) => sum + s.taken, 0) / seatings.length);
