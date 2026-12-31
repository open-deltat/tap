import { GONE, holdTogether, isHiddenFrom, type LimitedHoldDeps, type Outcome } from "./bookable-service";
import { dayAt } from "./own-hours";
import { dayIn, type CancelRule } from "./booking-rules";
import { freeTime } from "./free-time";
import { isList, itemsOf } from "./people-list";
import { isPlace, placeShapes, placeTimes, type Place } from "./place-times";
import type { Slot } from "./slots";

// "Anyone free": a guest wants the time and doesn't mind who has it. The hold decides, as everywhere:
// whoever is first in line is tried, and when somebody else was quicker, the next one, so a guest is
// refused only when nobody is free any more.

export interface Held {
  readonly holdId: string;
  readonly expiresAt: number;
  readonly cancel: CancelRule;
  /** What is held: the ones asked for, or whoever was free. */
  readonly ids: readonly string[];
}

/**
 * Who is free then, in the order they are tried: the cheapest first, because nobody asked for a dearer
 * one, then whoever has the fewest bookings that day, so that the work is spread. By chance where that
 * is equal.
 */
async function inLine(deps: Pick<LimitedHoldDeps, "dt">, place: Place, time: Slot, mostCents: number | null, now: number): Promise<string[]> {
  const priceOf = new Map(itemsOf(place.floor).map((i) => [i.id, i.priceCents ?? place.priceCents ?? 0]));
  const ids = [...priceOf.keys()].filter((id) => mostCents === null || (priceOf.get(id) ?? 0) <= mostCents);
  const free = await freeTime(deps.dt, placeShapes(place, ids), time, now);
  const there = placeTimes(place, ids, free, { start: time.start, end: time.start + 1 }).find((t) => t.end === time.end)?.free ?? [];
  if (there.length < 2) return [...there];
  const day = dayAt(place, place.id, dayIn(place.timezone)(time.start)) ?? time;
  const bookings = await deps.dt.bookings.getMany([...there], day);
  return there
    .map((id) => ({ id, cents: priceOf.get(id) ?? 0, booked: bookings[id]?.length ?? 0, chance: Math.random() }))
    .sort((a, b) => a.cents - b.cents || a.booked - b.booked || a.chance - b.chance)
    .map(({ id }) => id);
}

/**
 * Hold `ids` together, or with the id of a calendar that has a list of people or rooms, whoever is free
 * there then. `mostCents` is what the guest was told it costs, or null when nobody said.
 */
export async function holdWhoIsFree(deps: LimitedHoldDeps, ids: readonly string[], { start, end }: Slot, account: string | null, mostCents: number | null = null): Promise<Outcome<Held>> {
  const [only = ""] = ids;
  const place = ids.length === 1 ? deps.registry.get(only) : undefined;
  if (!isPlace(place) || !isList(place.floor)) {
    const held = await holdTogether(deps, ids, start, end, account);
    return held.ok ? { ok: true, value: { ...held.value, ids } } : held;
  }
  if (isHiddenFrom(deps.registry, place, account)) return GONE;
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return { ok: false, error: "That is not a valid span of time." };
  const now = (deps.now ?? Date.now)();
  const line = start < now ? [] : await inLine(deps, place, { start, end }, mostCents, now).catch(() => null);
  if (!line) return { ok: false, error: "That time could not be checked just now. Try again." };
  for (const id of line) {
    const held = await holdTogether(deps, [id], start, end, account);
    if (held.ok) return { ok: true, value: { ...held.value, ids: [id] } };
    // Anything else, such as too many holds or a sign-in, is about the guest or the day: the next one would say it too.
    if (!held.isTaken) return held;
  }
  return { ok: false, error: mostCents === null ? "Nobody is free then any more. Pick another time." : "Nobody is free then at the price the person agreed to. Pick another time, or ask them again.", isTaken: true };
}
