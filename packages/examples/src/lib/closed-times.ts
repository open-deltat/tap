import type { DeltaT } from "@open-deltat/client";
import { z } from "zod";
import { expandRecurrence } from "@open-deltat/client/recurrence";
import type { Outcome } from "./bookable-service";
import { calendarWrites } from "./calendar-writes";
import { writeOpenHours } from "./open-hours";
import { dayAt, withOwnHours } from "./own-hours";
import { isList } from "./people-list";
import { resourceIdsOf, type BookableRecord, type BookableRegistry } from "./public-bookables";
import type { Slot } from "./slots";

// Closing for once: a holiday, a private party, a broken table. deltat keeps it as a blocking rule on
// the calendar, which closes everything under it, or on one table. The weekly hours and the plan stay
// as they are, and writing the hours again (a save, the daily roll) leaves blocking rules alone.
//
// Bookings already made stay: closing is not cancelling, and the owner is told how many there are.

/** A time something is closed for once. `resourceId` is the calendar itself, or one table or seat. */
export interface ClosedTime extends Slot {
  readonly id: string;
  readonly resourceId: string;
}

const DAY_MS = 86_400_000;
export const MAX_CLOSED_DAYS = 62;
/** For each calendar, table or seat. Those that are over are deleted when the next one is added. */
export const MAX_CLOSED_TIMES = 200;

export const CloseInput = z
  .strictObject({
    /** Tables or seats by id, or null for everything. */
    items: z.array(z.string()).min(1, "Pick at least one.").nullable(),
    /** The first day, by the clock there, and the last one, the same when it is one day. */
    fromDay: z.iso.date("A day is written YYYY-MM-DD."),
    toDay: z.iso.date("A day is written YYYY-MM-DD."),
    /** Hours of that day, or null for all of it. An end before the start is on the next day. */
    hours: z
      .strictObject({
        from: z.iso.time({ precision: -1, error: "A time is written HH:MM, for example 18:00." }),
        to: z.union([z.iso.time({ precision: -1 }), z.literal("24:00")], "A time is written HH:MM, for example 22:00."),
      })
      .refine((h) => h.from !== h.to, "The closed hours are empty: from and to are the same.")
      .nullable(),
  })
  .refine((c) => c.toDay >= c.fromDay, "The last day is before the first.")
  .refine((c) => Date.parse(c.toDay) - Date.parse(c.fromDay) < MAX_CLOSED_DAYS * DAY_MS, `Close at most ${MAX_CLOSED_DAYS} days at once.`)
  .refine((c) => c.hours === null || c.toDay === c.fromDay, "Hours belong to one day. Close them day by day, or leave them out to close whole days.");
export type CloseInput = z.infer<typeof CloseInput>;

export interface ClosedTimesDeps {
  readonly dt: DeltaT;
  readonly registry: Pick<BookableRegistry, "authorizeOwner">;
  readonly now?: () => number;
}

const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });
const NOT_YOURS = "You do not own this calendar.";

/** What is closed of `id`, the calendar or one on it: a whole day is as long as the day of whoever is there (dayAt). */
function spanOf(record: BookableRecord, id: string, { fromDay, toDay, hours }: CloseInput): Slot | null {
  if (!hours) {
    const [first, last] = [dayAt(record, id, fromDay), dayAt(record, id, toDay)];
    return first && last && { start: first.start, end: last.end };
  }
  // Clocks that change can cut a time in two. What lies between is closed as well.
  const parts = expandRecurrence({ daysOfWeek: [0, 1, 2, 3, 4, 5, 6], startTime: hours.from, endTime: hours.to, fromDate: fromDay, toDate: toDay, timeZone: record.timezone });
  const [first, last] = [parts.at(0), parts.at(-1)];
  return first && last ? { start: first.start, end: last.end } : null;
}

/** Everything closed for once on a calendar and its tables that is not over, soonest first. */
export async function closedTimes(dt: DeltaT, record: BookableRecord, now: number): Promise<ClosedTime[]> {
  const rules = await Promise.all(resourceIdsOf(record).map((id) => dt.rules.get(id)));
  return rules
    .flat()
    .filter((r) => r.blocking && r.end > now)
    .map(({ id, resourceId, start, end }) => ({ id, resourceId, start, end }))
    .sort((a, b) => a.start - b.start);
}

/** Close a calendar, or some of its tables, for once. Also says how many are booked or being booked in that time. */
export async function closeForOnce(
  deps: ClosedTimesDeps,
  input: { id: string; owner: string; close: unknown }
): Promise<Outcome<{ closed: ClosedTime[]; stillBooked: number }>> {
  const { dt, registry } = deps;
  const now = (deps.now ?? Date.now)();
  if (!registry.authorizeOwner(input.id, input.owner)) return fail(NOT_YOURS);
  const parsed = CloseInput.safeParse(input.close);
  if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "That cannot be read.");
  // In the queue a plan is saved in, so that no table is closed while it is being erased.
  return calendarWrites(input.id, async (): Promise<Outcome<{ closed: ClosedTime[]; stillBooked: number }>> => {
    const record = registry.authorizeOwner(input.id, input.owner);
    if (!record) return fail(NOT_YOURS);
    const onPlan = new Set(record.floor?.items.map((i) => i.id));
    const items = parsed.data.items && [...new Set(parsed.data.items)];
    if (items?.some((id) => !onPlan.has(id))) return fail(`${isList(record.floor) ? "One of them is not on this calendar" : "One of these tables or seats is not on the plan"} any more. Load it again.`);
    const targets = (items ?? [input.id]).flatMap((id) => {
      const span = spanOf(record, id, parsed.data);
      return span ? [{ id, span }] : [];
    });
    if (targets.length === 0) return fail("The clocks change over that time. Pick other hours.");
    if (targets.every(({ span }) => span.end <= now)) return fail("That time is over already.");

    const rules = new Map(await Promise.all(targets.map(async ({ id }) => [id, (await dt.rules.get(id)).filter((r) => r.blocking)] as const)));
    // Asked twice, it is closed once.
    const open = targets.filter(({ id, span }) => !rules.get(id)?.some((r) => r.start <= span.start && r.end >= span.end));
    const over = [...rules.values()].flat().filter((r) => r.end <= now);
    await Promise.all(over.map((r) => dt.rules.delete(r.id)));
    if (open.some(({ id }) => (rules.get(id) ?? []).filter((r) => r.end > now).length >= MAX_CLOSED_TIMES)) {
      return fail(`That is closed ${MAX_CLOSED_TIMES} times already. Close longer times instead, or change the weekly hours.`);
    }
    await dt.rules.create(open.map(({ id, span }) => ({ resourceId: id, ...span, blocking: true })));

    const spans = new Map(items ? targets.map(({ id, span }) => [id, span]) : resourceIdsOf(record).flatMap((id) => targets.map(({ span }) => [id, span])));
    const isIn = (b: Slot & { readonly resourceId: string }) => {
      const span = spans.get(b.resourceId);
      return span !== undefined && b.start < span.end && b.end > span.start;
    };
    const [within, around] = [[...spans.keys()], { start: Math.min(...targets.map((t) => t.span.start)), end: Math.max(...targets.map((t) => t.span.end)) }];
    // A guest who is about to confirm or is paying still gets the time. Holds first: one that is booked
    // in between is then counted twice, not missed.
    const held = Object.values(await dt.holds.getMany(within, around)).flat().filter((h) => h.expiresAt > now && isIn(h));
    const booked = Object.values(await dt.bookings.getMany(within, around)).flat().filter((b) => b.end > now && isIn(b));
    return {
      ok: true,
      value: {
        closed: (await closedTimes(dt, record, now)).filter((c) => targets.some(({ id, span }) => id === c.resourceId && c.start <= span.start && c.end >= span.end)),
        stillBooked: held.length + booked.length,
      },
    };
  });
}

/** Open again what was closed for once. The weekly hours decide then, as before. */
export async function openAgain(deps: ClosedTimesDeps, input: { id: string; owner: string; closedId: string }): Promise<Outcome<null>> {
  if (!deps.registry.authorizeOwner(input.id, input.owner)) return fail(NOT_YOURS);
  return calendarWrites(input.id, async (): Promise<Outcome<null>> => {
    const record = deps.registry.authorizeOwner(input.id, input.owner);
    if (!record) return fail(NOT_YOURS);
    const now = (deps.now ?? Date.now)();
    // deltat deletes a rule by its bare id, so it has to be one of this calendar's, and one that closes.
    const mine = await closedTimes(deps.dt, record, now);
    const closed = mine.find((c) => c.id === input.closedId);
    if (!closed) return fail("That is open already.");
    await deps.dt.rules.delete(closed.id);
    // Hours that were written while all was closed leave that time out (open-hours.ts).
    if (closed.resourceId !== record.id || record.notOpenYet || !withOwnHours(record.floor)) return { ok: true, value: null };
    const written = await writeOpenHours(deps.dt, record, now).catch(() => null);
    return written?.ok ? written : fail("It is open again, but not everybody's own hours could be written just now. Save one of them again.");
  });
}
