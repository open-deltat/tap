import type { AvailabilitySlot } from "../../lib/schemas";
import type { Bar, Service, Table } from "./read";
import { SEATING_MINUTES, STEP_MINUTES } from "./structure";

const SEATING_MS = SEATING_MINUTES * 60_000;
const STEP_MS = STEP_MINUTES * 60_000;

export interface Seating extends AvailabilitySlot {
  /** Tables nobody has for all of it, the smallest first. */
  readonly free: readonly Table[];
  /** Of the tables, from 0 to 1. */
  readonly taken: number;
}

/** Every time a table can be had while the restaurant is open. */
export function seatingsOf(hours: readonly AvailabilitySlot[], tables: readonly Table[], freeTimes: Service["tables"]): Seating[] {
  const bySize = [...tables].sort((a, b) => a.maxGuests - b.maxGuests);
  return hours.flatMap((open) => {
    const count = Math.max(0, Math.floor((open.end - open.start - SEATING_MS) / STEP_MS) + 1);
    return Array.from({ length: count }, (_, i) => {
      const start = open.start + i * STEP_MS;
      const end = start + SEATING_MS;
      const free = bySize.filter((t) => freeTimes[t.id]?.some((s) => s.start <= start && s.end >= end));
      return { start, end, free, taken: bySize.length === 0 ? 0 : 1 - free.length / bySize.length };
    });
  });
}

/** Seats at the bar nobody has at any moment of it. Every booking there is one seat, and is reset like a table. */
export function stoolsFreeAt({ start, end }: AvailabilitySlot, { capacity, bufferMinutes }: Bar, bookings: readonly AvailabilitySlot[]): number {
  const reset = bufferMinutes * 60_000;
  const others = bookings.filter((b) => b.start < end + reset && b.end + reset > start);
  // Most are taken either right away or when somebody else sits down.
  const moments = [start, ...others.map((b) => b.start).filter((at) => at > start)];
  const most = Math.max(...moments.map((at) => others.filter((b) => b.start <= at && b.end + reset > at).length));
  return Math.max(0, capacity - most);
}

export const fitting = (seating: Seating, guests: number): readonly Table[] => seating.free.filter((t) => t.maxGuests >= guests);

/** Those with a table for this many that have not begun, the closest to `at` first. */
export const openNear = (seatings: readonly Seating[], guests: number, at: number, now: number): Seating[] =>
  seatings.filter((s) => s.start > now && fitting(s, guests).length > 0).sort((a, b) => Math.abs(a.start - at) - Math.abs(b.start - at));
