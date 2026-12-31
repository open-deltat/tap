import type { Weekday } from "@open-deltat/shared/busy-hours";
import { addLocalDays, baseMs, toDateStr } from "../../actions/seed-helpers";
import { scheduleOccurrences } from "../../actions/schedule-window";
import { dt } from "../../lib/deltat";
import { demandAt, takenSeats } from "./audience";
import { SEAT_NUMBERS, SEAT_ROWS, showtimes } from "./structure";

// Other guests, so that the cinema has a quiet afternoon and full evening shows. Their bookings are
// ordinary ones. Only what a visitor books is cleared again (lib/session-bookings.ts).

const RESERVED = "Reserved";
const GUEST_DAYS = 7;

export interface GuestScreen {
  readonly id: string;
  readonly firstShow: number;
}

let filled: { readonly key: string; readonly done: Promise<void> } | null = null;

/** Gives the next days their guests, once a day. An empty cinema still works, so a fault here stops no page. */
export function seatGuests(screens: readonly GuestScreen[]): Promise<void> {
  const key = `${screens.map((s) => s.id).join()} ${baseMs()}`;
  if (filled?.key !== key) {
    const done = fill(screens).catch((err) => {
      console.error("the example cinema got no guests:", err);
      filled = null;
    });
    filled = { key, done };
  }
  return filled.done;
}

async function fill(screens: readonly GuestScreen[]): Promise<void> {
  const today = baseMs();
  // One day more, because the last show of the last day ends after its midnight.
  const window = { start: today, end: addLocalDays(today, GUEST_DAYS + 1) };
  for (const { id, firstShow } of screens) {
    const seats = await dt.resources.get({ parentId: id });
    const ids = seats.map((s) => s.id);
    const [free, booked] = await Promise.all([dt.availability.getMany({ resourceIds: ids, ...window }), dt.bookings.getMany(ids, window)]);
    const reserved = new Set(Object.values(booked).flat().flatMap((b) => (b.label === RESERVED ? [b.start] : [])));
    // By name and not by id, so that the same show looks the same on every server.
    const byName = new Map(seats.map((s) => [s.name, s.id]));

    for (const { start, end } of scheduleOccurrences(showtimes(firstShow), { today, coveredThrough: 0, horizonDays: GUEST_DAYS })) {
      if (reserved.has(start)) continue;
      const at = new Date(start);
      const share = demandAt(at.getHours(), at.getDay() as Weekday);
      const guests = takenSeats(SEAT_ROWS, SEAT_NUMBERS, share, `${toDateStr(at)} ${at.getHours()} ${firstShow}`).flatMap((name) => {
        const resourceId = byName.get(name);
        const isFree = resourceId && free[resourceId]?.some((s) => s.start <= start && s.end >= end);
        return isFree ? [{ resourceId, start, end, label: RESERVED }] : [];
      });
      if (guests.length > 0) await dt.bookings.create(guests);
    }
  }
}
