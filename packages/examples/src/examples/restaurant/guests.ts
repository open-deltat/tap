import { busyDay, restaurantDemand, type Weekday } from "@open-deltat/shared/busy-hours";
import { addLocalDays, baseMs, toDateStr } from "../../actions/seed-helpers";
import { dt } from "../../lib/deltat";
import type { Bar, Table } from "./read";
import { CLOSES, GUEST_DAYS, OPENS, SEATING_MINUTES, STEP_MINUTES, TURNOVER_MINUTES } from "./structure";

// Other guests, so that the restaurant has a quiet afternoon and a full evening. Their bookings are
// ordinary ones. Only what a visitor books is cleared again (lib/session-bookings.ts).

const RESERVED = "Reserved";
/** Of the usual demand. With all of it every evening is full from six until it closes, and there is nothing to pick. */
const SHARE = 0.7;

let filled: { readonly key: string; readonly done: Promise<void> } | null = null;

/** Gives the next days their guests, once a day. An empty restaurant still works, so a fault here stops no page. */
export function seatGuests(restaurantId: string, tables: readonly Table[], bar: Bar | null): Promise<void> {
  const key = `${restaurantId} ${baseMs()}`;
  if (filled?.key !== key) {
    const done = fill(tables, bar).catch((err) => {
      console.error("the example restaurant got no guests:", err);
      filled = null;
    });
    filled = { key, done };
  }
  return filled.done;
}

async function fill(tables: readonly Table[], bar: Bar | null): Promise<void> {
  const today = baseMs();
  const window = { start: today, end: addLocalDays(today, GUEST_DAYS) };
  const tableIds = tables.map((t) => t.id);
  const [free, booked] = await Promise.all([dt.availability.getMany({ resourceIds: tableIds, ...window }), dt.bookings.getMany(tableIds, window)]);
  const reserved = Object.values(booked).flat().filter((b) => b.label === RESERVED);
  // By name and not by id, so that the same evening looks the same on every server.
  const stools = bar ? Array.from({ length: bar.capacity }, (_, i) => ({ resourceId: bar.id, name: `${bar.name} ${i + 1}` })) : [];
  const places = new Map([...tables.map((t) => ({ resourceId: t.id, name: t.name })), ...stools].map((p) => [p.name, p.resourceId]));

  for (let i = 0; i < GUEST_DAYS; i++) {
    const day = addLocalDays(today, i);
    if (reserved.some((b) => b.start >= day && b.start < addLocalDays(day, 1))) continue;
    const seatings = busyDay([...places.keys()], {
      demand: (hour, weekday) => SHARE * restaurantDemand(hour, weekday),
      weekday: new Date(day).getDay() as Weekday,
      opens: OPENS,
      // The last guests leave when it closes, and nobody waits for their table.
      closes: CLOSES + TURNOVER_MINUTES / 60,
      every: STEP_MINUTES,
      takes: SEATING_MINUTES + TURNOVER_MINUTES,
      key: toDateStr(new Date(day)),
    });
    const guests = seatings.flatMap(({ place, hour }) => {
      const resourceId = places.get(place);
      const start = new Date(day).setHours(Math.floor(hour), (hour % 1) * 60);
      const end = start + SEATING_MINUTES * 60_000;
      const isFree = resourceId === bar?.id || (resourceId && free[resourceId]?.some((s) => s.start <= start && s.end >= end));
      return resourceId && isFree ? [{ resourceId, start, end, label: RESERVED }] : [];
    });
    if (guests.length > 0) await dt.bookings.create(guests);
  }
}
