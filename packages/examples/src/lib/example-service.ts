import type { DeltaT } from "@open-deltat/client";
import { expandRecurrence } from "@open-deltat/client/recurrence";
import { ulid } from "ulid";
import { dateRangeInZone } from "../examples/builder/schedule";
import { opaqueRef, type BookingDetailsStore } from "./booking-details";
import type { Outcome } from "./bookable-service";
import { calendarWrites } from "./calendar-writes";
import { toCreateInput } from "./calendars-mcp";
import { closeForOnce } from "./closed-times";
import { EXAMPLE_CALENDARS, EXAMPLE_DAYS, type ExampleCalendar, type When } from "./example-business";
import type { MeetingService } from "./meeting-request-service";
import type { MyCalendarsService } from "./my-calendars";
import { offeredTimes } from "./offered-times";
import { weekOf } from "./own-hours";
import { itemsOf } from "./people-list";
import { isDrawn } from "./place-times";
import { resourceIdsOf, type BookableRecord, type BookableRegistry } from "./public-bookables";
import type { Slot } from "./slots";

// Opening the made-up business (example-business.ts) for one account, and removing it again. Its
// calendars are ordinary ones with `example` on them, and what must not happen with one is refused
// where it would happen: search, mail, cards, passes, and anybody else looking at it.

/** People who have one open at the same time. Its guests are stored among the real ones, which must keep most of the room (booking-details.ts). */
export const MAX_EXAMPLES = 50;

const DAY_MS = 86_400_000;
const DAYS = [0, 1, 2, 3, 4, 5, 6];
const NOT_MADE = "The example could not be opened just now, and nothing was left behind. Try again.";

export interface ExampleDeps {
  readonly dt: DeltaT;
  readonly registry: BookableRegistry;
  readonly details: BookingDetailsStore;
  readonly calendars: Pick<MyCalendarsService, "create" | "check" | "delete">;
  readonly meetings: Pick<MeetingService, "madeUp" | "approve">;
  readonly now?: () => number;
}

export interface Examples {
  /** The account's own example, made now if there is none. The answer is the calendar to look at first. */
  open(owner: string, browserZone: string): Promise<Outcome<{ id: string }>>;
  /** Remove it with everything on it. Fine to ask when there is none. */
  remove(owner: string): Promise<Outcome<null>>;
  /** Remove those nobody removed. */
  removeOld(): Promise<void>;
}

/** When an example calendar goes by itself. */
export const exampleEnds = ({ createdAt }: Pick<BookableRecord, "createdAt">): number => createdAt + EXAMPLE_DAYS * DAY_MS;

/** Null in the hour the clocks skip. */
function startOf(opened: number, timeZone: string, { inDays, at }: When): number | null {
  const { toDate: day } = dateRangeInZone(opened, timeZone, inDays);
  const [span] = expandRecurrence({ daysOfWeek: DAYS, startTime: at, endTime: "24:00", fromDate: day, toDate: day, timeZone });
  return span?.start ?? null;
}

/** When something in the example is, however long ago it was opened. */
export const exampleTime = ({ createdAt, timezone }: Pick<BookableRecord, "createdAt" | "timezone">, when: When): number | null => startOf(createdAt, timezone, when);

/** The times the calendar, or one table, person or room on it, has from one day of the example to another. */
const timesOn = (record: BookableRecord, id: string, opened: number, fromDay: number, toDay = fromDay): Slot[] => {
  const day = (inDays: number) => dateRangeInZone(opened, record.timezone, inDays).toDate;
  return offeredTimes({ ...record, week: weekOf(record, id), turnoverMinutes: record.floor?.turnoverMinutes ?? 0, fromDay: day(fromDay), toDay: day(toDay) });
};

/** The first day from `inDays` on that one of these has times on. */
const nextOpenDay = (record: BookableRecord, ids: readonly string[], opened: number, inDays: number): number =>
  DAYS.map((more) => inDays + more).find((day) => ids.some((id) => timesOn(record, id, opened, day).length > 0)) ?? inDays;

/** When the first time is of the day on which somebody in the example is away. Null once they are off the list. */
export function exampleAway(record: BookableRecord, { name, fromDay }: { readonly name: string; readonly fromDay: number }): number | null {
  const one = record.floor && itemsOf(record.floor).find((i) => i.name === name);
  if (!one) return null;
  return timesOn(record, one.id, record.createdAt, nextOpenDay(record, [one.id], record.createdAt, fromDay))[0]?.start ?? null;
}

export function createExamples(deps: ExampleDeps): Examples {
  const { dt, registry, details, calendars, meetings } = deps;
  const now = deps.now ?? Date.now;
  const of = (owner: string) => registry.listOwned(owner).filter((r) => r.example);
  /** One thing at a time for one person: a second press waits and finds what the first one made. */
  const alone = <T>(owner: string, work: () => Promise<T>) => calendarWrites(`example of ${owner}`, work);

  const timeOn = ({ timezone, slotMinutes }: BookableRecord, when: When): Slot | null => {
    const start = startOf(now(), timezone, when);
    return start === null ? null : { start, end: start + slotMinutes * 60_000 };
  };

  async function fill(owner: string, record: BookableRecord, { bookings, requests, closed }: ExampleCalendar): Promise<void> {
    const byName = new Map(record.floor?.items.map((i) => [i.name, i.id]));
    const idsOf = (names: readonly string[]) => names.flatMap((name) => byName.get(name) ?? []);
    const offered = new Map(resourceIdsOf(record).map((id) => [id, new Set(timesOn(record, id, now(), 0, EXAMPLE_DAYS - 1).map((t) => t.start))]));

    const booked = bookings.flatMap(({ guest, tables, answers = [], ...when }) => {
      const time = timeOn(record, when);
      const label = opaqueRef();
      const ids = tables ? idsOf(tables) : [record.id];
      if (!time || !ids.every((id) => offered.get(id)?.has(time.start))) return [];
      return ids.map((resourceId) => ({ booking: { id: ulid(), resourceId, ...time, label }, guest, answers }));
    });
    await dt.bookings.create(booked.map(({ booking }) => booking));
    await details.put(
      ...booked.map(({ booking: { id, resourceId }, guest, answers }) => ({
        bookingId: id,
        calendarId: resourceId,
        account: guest === null ? owner : null,
        name: guest ?? "You",
        email: null,
        note: null,
        answers,
        cancel: record.rules.cancel,
        source: "web" as const,
        createdAt: now(),
      }))
    );

    for (const { guest, note, approved, ...when } of requests) {
      const time = timeOn(record, when);
      const request = time && meetings.madeUp({ calendarId: record.id, owner, name: guest, note, ...time });
      if (!request || !approved) continue;
      const answered = await meetings.approve({ requestId: request.id, owner });
      if (!answered.ok) throw new Error(answered.error);
    }

    // After the bookings, as it happens: who has booked still comes.
    for (const { fromDay, toDay, hours, tables } of closed) {
      const items = tables && idsOf(tables);
      const later = nextOpenDay(record, items ?? [record.id], now(), fromDay) - fromDay;
      const day = (inDays: number) => dateRangeInZone(now(), record.timezone, inDays + later).toDate;
      const close = { items, fromDay: day(fromDay), toDay: day(toDay), hours };
      const done = await closeForOnce({ dt, registry, now }, { id: record.id, owner, close });
      if (!done.ok) throw new Error(done.error);
    }
  }

  async function removeNow(owner: string): Promise<Outcome<null>> {
    for (const { id } of of(owner)) {
      const gone = await calendars.delete(owner, id);
      if (!gone.ok) return gone;
    }
    return { ok: true, value: null };
  }

  async function make(owner: string, timezone: string): Promise<Outcome<{ id: string }>> {
    const made: string[] = [];
    for (const calendar of EXAMPLE_CALENDARS) {
      const created = await calendars.create(owner, { ...toCreateInput({ ...calendar.args, timezone }), example: true });
      if (!created.ok) return { ok: false, error: created.error };
      const record = registry.authorizeOwner(created.value.id, owner);
      if (!record) return { ok: false, error: NOT_MADE };
      await fill(owner, record, calendar);
      made.push(record.id);
    }
    const [id] = made;
    return id ? { ok: true, value: { id } } : { ok: false, error: NOT_MADE };
  }

  return {
    open: (owner, browserZone) =>
      alone(owner, async (): Promise<Outcome<{ id: string }>> => {
        const there = of(owner);
        const first = there.find(isDrawn) ?? there[0];
        if (first && there.length === EXAMPLE_CALENDARS.length) return { ok: true, value: { id: first.id } };
        if (registry.list().filter((r) => r.example).length >= MAX_EXAMPLES * EXAMPLE_CALENDARS.length) {
          return { ok: false, error: "Too many people have the example open right now. Try again tomorrow." };
        }
        // What a start that was cut off left behind, or one with a calendar deleted from it.
        const cleared = await removeNow(owner);
        if (!cleared.ok) return cleared;
        const timezone = calendars.check({ name: "Example", timezone: browserZone }).ok ? browserZone : "UTC";
        const made = await make(owner, timezone).catch((err: unknown): Outcome<{ id: string }> => {
          console.error("an example could not be opened:", err);
          return { ok: false, error: NOT_MADE };
        });
        if (!made.ok) await removeNow(owner);
        return made;
      }),

    remove: (owner) => alone(owner, () => removeNow(owner)),

    async removeOld() {
      const over = registry.list().filter((r) => r.example && exampleEnds(r) <= now());
      const owners = new Set(over.flatMap(({ id }) => registry.ownerOf(id) ?? []));
      for (const owner of owners) {
        const gone = await alone(owner, () => removeNow(owner));
        if (!gone.ok) console.error("an example that is over could not be removed yet:", gone.error);
      }
    },
  };
}
