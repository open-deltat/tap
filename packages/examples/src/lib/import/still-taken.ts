import type { DeltaT } from "@open-deltat/client";
import type { BookingDetailsStore } from "../booking-details";
import { createCalendarWrites } from "../calendar-writes";
import { whileClosing } from "../closing";
import { resourceIdsOf, type BookableRegistry } from "../public-bookables";
import { applyChanges, closeLeftOpen, pieceIdOf, readPresent, type Change } from "./copy-bookings";
import { createTimeline, lacking, withTurnover, type Span } from "./timeline";

// Two entries of an old calendar can have the same time, and deltat takes one. The other waits for that
// time (OldEntry). When the first goes, however it goes, the time is the other one's and not free: here
// it gets its booking.
//
// Nothing depends on this being quick, or on every way to cancel knowing about it. What an entry waits
// for can be held by nobody (`takenAway`, closing.ts). This makes it a booking that its owner sees like
// any other.

export interface StillTaken {
  /** Do something to what is booked on these calendars or tables of one place, then give the time that came free to the entries that wait for it. */
  after<T>(ids: readonly string[], work: () => Promise<T>): Promise<T>;
  /** The same for whatever a restart, an outage of deltat or somebody's hold left waiting. Everything once, and then what is still open. */
  finish(): Promise<void>;
}

export interface StillTakenDeps {
  readonly dt: DeltaT;
  readonly details: BookingDetailsStore;
  readonly registry: Pick<BookableRegistry, "get">;
  readonly now?: () => number;
}

/** A hold that was placed in between is given back within moments. */
const TRIES = 5;
const PAUSE_MS = 100;

export function createStillTaken({ dt, details, registry, now = Date.now }: StillTakenDeps): StillTaken {
  const inTurn = createCalendarWrites();
  const calendarOf = (id: string): string => registry.get(id)?.partOf ?? id;
  /** Null until everything was looked at once. */
  const open: { calendars: Set<string> | null } = { calendars: null };

  /** Whether nothing waits any more that could have its time. */
  async function settleOnce(calendarId: string, resourceId: string): Promise<boolean> {
    const [present] = await readPresent({ dt, details, now }, calendarId, [resourceId]);
    if (!present || present.remembered.length === 0) return true;
    await closeLeftOpen(dt, calendarId);
    const { capacity, turnover, imported, own } = present;
    const timeline = createTimeline<Span>(capacity);
    [...imported, ...own].forEach((span) => timeline.put(withTurnover(span, turnover)));
    const ids = new Set(imported.map((b) => b.id));

    // In the order they were copied in, so that a day off gets what the appointments leave.
    const waiting = present.remembered.toSorted((a, b) => Number(a.oldEntry.wholeDay) - Number(b.oldEntry.wholeDay) || a.oldEntry.start - b.oldEntry.start || a.oldEntry.end - b.oldEntry.end);
    const looked = waiting.map(({ id, said, oldEntry }) => {
      const needs = withTurnover(oldEntry, turnover);
      const places = oldEntry.wholeDay ? capacity : Math.min(capacity, oldEntry.places);
      const pieces = imported.filter((b) => b.label === oldEntry.label).map((b) => withTurnover(b, turnover));
      const add: Change["add"][number][] = [];
      for (let place = 0; place < places; place += 1) {
        const parts = lacking(needs, pieces, places, turnover)
          .flatMap((part) => timeline.open(part))
          .filter((part) => part.end - part.start > turnover);
        for (const part of parts) {
          timeline.put(part);
          pieces.push(part);
          const booking = { start: part.start, end: part.end - turnover };
          let copy = 1;
          while (ids.has(pieceIdOf(id, resourceId, { ...booking, copy }))) copy += 1;
          const piece = pieceIdOf(id, resourceId, { ...booking, copy });
          ids.add(piece);
          add.push({ ...booking, id: piece, said, label: oldEntry.label });
        }
      }
      const [only] = pieces;
      const isOne = pieces.length === 1 && only?.start === needs.start && only.end === needs.end;
      return { row: { id, said, oldEntry: { ...oldEntry, lacks: lacking(needs, pieces, places, turnover) } }, add, isOne: isOne && oldEntry.places <= places };
    });

    const change = { resourceId, add: looked.flatMap((l) => l.add), remember: [], update: [], remove: [], forget: [] };
    if (change.add.length > 0 && (await applyChanges({ dt, details, now }, calendarId, [change])).refused > 0) return false;
    // After the bookings: until they are made, the time is still waited for.
    const before = new Map(present.remembered.map((r) => [r.id, JSON.stringify(r.oldEntry)]));
    const remember = looked.filter((l) => !l.isOne && before.get(l.row.id) !== JSON.stringify(l.row.oldEntry)).map((l) => l.row);
    await applyChanges({ dt, details, now }, calendarId, [{ ...change, add: [], remember, forget: looked.filter((l) => l.isOne).map((l) => l.row.id) }]);
    // Somebody's hold runs out or is let go, and nobody says so.
    const held = (await dt.holds.get(resourceId)).filter((h) => h.expiresAt > now());
    return !looked.some((l) => l.row.oldEntry.lacks.some((lack) => held.some((h) => h.start < lack.end && h.end > lack.start)));
  }

  async function settle(calendarId: string, ids: readonly string[]): Promise<void> {
    const waiting = new Set((await details.forCalendars(ids)).filter((d) => d.oldEntry && d.oldEntry.end > now()).map((d) => d.calendarId));
    for (const id of waiting) {
      // All of the place: outside its opening hours it is opened for a moment to take the booking.
      const place = registry.get(calendarId);
      const isDone = await whileClosing(place ? resourceIdsOf(place) : [id], async () => {
        for (let tries = 1; tries <= TRIES; tries += 1) {
          if (await settleOnce(calendarId, id)) return true;
          await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
        }
        return false;
      });
      if (!isDone) open.calendars?.add(id);
    }
  }

  /** What came before is done, and its answer stands, whether or not this works. */
  const settleOrLater = (calendarId: string, ids: readonly string[]): Promise<void> =>
    settle(calendarId, ids).catch((err: unknown) => {
      ids.forEach((id) => open.calendars?.add(id));
      console.error(`an old entry could not get its time yet, and is tried again: ${err instanceof Error ? err.message : "unknown error"}`);
    });

  return {
    after(ids, work) {
      const [first] = ids;
      if (first === undefined) return work();
      const calendarId = calendarOf(first);
      return inTurn(calendarId, async () => {
        try {
          return await work();
        } finally {
          await settleOrLater(calendarId, ids);
        }
      });
    },
    async finish() {
      if (open.calendars === null) {
        const all = await details.oldEntries();
        // Of a calendar whose deletion was cut off before its last step.
        await details.erase({ bookingId: all.filter((d) => !registry.get(d.calendarId)).map((d) => d.bookingId) });
        open.calendars = new Set(all.map((d) => d.calendarId));
      }
      const ids = open.calendars;
      open.calendars = new Set();
      for (const id of ids) {
        if (registry.get(id)) await inTurn(calendarOf(id), () => settleOrLater(calendarOf(id), [id]));
      }
    },
  };
}
