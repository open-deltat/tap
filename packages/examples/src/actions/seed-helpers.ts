import { dt } from "../lib/deltat";
import type { Resource, Rule } from "@open-deltat/client";
import {
  addLocalDays,
  coveredThrough,
  daily,
  HORIZON_DAYS,
  scheduleOccurrences,
  startOfLocalDay,
  type DaySchedule,
} from "./schedule-window";

export { addLocalDays, coveredThrough, daily, startOfLocalDay, type DaySchedule };

/** A calendar, under `parentId` if there is one. */
export async function createVenue(name: string, bufferMinutes: number, parentId?: string): Promise<Resource> {
  return dt.resources.create({ parentId, name, bufferAfter: bufferMinutes * 60_000 || undefined });
}

/** Idempotency within a visitor subtree: find a direct child of `parentId` by name. */
export async function findChildByName(parentId: string, name: string): Promise<string | null> {
  const children = await dt.resources.get({ parentId });
  return children.find((c) => c.name === name)?.id ?? null;
}

export async function createSeats(
  parentId: string,
  rows: (string | number)[],
  cols: (string | number)[],
  bufferMinutes: number
): Promise<Resource[]> {
  const bufferAfter = bufferMinutes * 60_000 || undefined;
  // One multi-row INSERT for the whole grid instead of a round-trip per seat.
  return dt.resources.createMany(rows.flatMap((row) => cols.map((col) => ({ parentId, name: `${row}${col}`, bufferAfter }))));
}

export async function prebookSeats(
  seats: Resource[],
  count: number,
  start: number,
  durMinutes: number,
  label = "Sold"
): Promise<void> {
  const end = start + durMinutes * 60_000;
  for (const seat of seats.slice(0, count)) {
    await dt.bookings.create([{ resourceId: seat.id, start, end, label }]);
  }
}

/**
 * Extend `resourceId`'s open hours so they run from today to today + `horizonDays`, creating only
 * the occurrences that are missing.
 *
 * Safe to call on every page view, which is the point: a seed guarded only by "does this root
 * exist" freezes its open hours on the day it first ran, and the demo goes dark the moment that
 * window lapses. Asking about coverage instead makes the first seed and every later top-up the
 * same call.
 *
 * Returns the occurrences it created (empty when coverage was already sufficient), so a caller
 * that decorates its schedule (enrollments, sold seats) can decorate exactly the new days.
 */
export async function ensureSchedule(
  resourceId: string,
  schedule: DaySchedule,
  opts: { horizonDays?: number; from?: number } = {}
): Promise<{ start: number; end: number }[]> {
  const occurrences = scheduleOccurrences(schedule, {
    today: baseMs(),
    coveredThrough: coveredThrough(await dt.rules.get(resourceId)),
    horizonDays: opts.horizonDays ?? HORIZON_DAYS,
    from: opts.from,
  });
  if (occurrences.length === 0) return [];
  await dt.rules.create(
    occurrences.map((o) => ({ resourceId, start: o.start, end: o.end, blocking: false }))
  );
  return occurrences;
}

/**
 * Keep a single "always open" umbrella rule stretched to today + `horizonDays`. For venues whose
 * children carry the real schedule (a hotel's room types, a gym's courses) and whose own window
 * exists only to be a roof over them.
 *
 * Widens the existing rule rather than appending a second one, so a deployment that has been up
 * for a year still has exactly one umbrella instead of 365 abutting slivers.
 */
export async function ensureOpenWindow(
  resourceId: string,
  opts: { horizonDays?: number; from?: number } = {}
): Promise<{ start: number; end: number }> {
  const until = addLocalDays(baseMs(), opts.horizonDays ?? HORIZON_DAYS);
  const open = (await dt.rules.get(resourceId)).filter((r) => !r.blocking);
  const widest = open.reduce<Rule | null>((best, r) => (!best || r.end > best.end ? r : best), null);

  if (!widest) {
    const start = opts.from ?? baseMs();
    await dt.rules.create([{ resourceId, start, end: until, blocking: false }]);
    return { start, end: until };
  }
  if (widest.end < until) {
    await dt.rules.update(widest.id, { start: widest.start, end: until, blocking: false });
  }
  const start = open.reduce((lo, r) => Math.min(lo, r.start), widest.start);
  return { start, end: Math.max(widest.end, until) };
}


export async function findRootByName(name: string): Promise<string | null> {
  const roots = await dt.resources.get({ roots: true });
  const found = roots.find((r) => r.name === name);
  return found?.id ?? null;
}

export function baseMs(): number {
  const now = new Date();
  const base = new Date(now);
  base.setHours(0, 0, 0, 0);
  return base.getTime();
}

export function toDateStr(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

