// When places are busy. The examples fill themselves with it and the tests send their guests by it, so
// a full Friday evening is the same in both.

/** 0 is Sunday, as `Date.getDay` counts. */
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

/** How many want to come at `hour` for each place there is: 0.5 fills half of it, and above 1 some go home. */
export type Demand = (hour: number, weekday: Weekday) => number;

const FRIDAY = 5;

/** Straight lines between points of [hour, demand]. Nobody comes before the first or after the last. */
function between(points: readonly (readonly [number, number])[], hour: number): number {
  const next = points.findIndex(([at]) => at >= hour);
  const [to, from] = [points[next], points[next - 1] ?? points[next]];
  if (!to || !from || hour < from[0]) return 0;
  return to[0] === from[0] ? to[1] : from[1] + ((hour - from[0]) / (to[0] - from[0])) * (to[1] - from[1]);
}

const RESTAURANT_DAY = [[11, 0.15], [12, 0.6], [13, 0.75], [14, 0.4], [15, 0.15], [16.5, 0.2], [17, 0.5], [18, 1.1], [19, 1.6], [20, 1.4], [21, 0.6], [22, 0.2]] as const;
const RESTAURANT_WEEK = [0.8, 0.65, 0.65, 0.75, 0.85, 1, 1] as const;

/** Lunch at one, dinner at seven, and seven is full on a Monday too. Friday and Saturday are full from six to half past eight. */
export const restaurantDemand: Demand = (hour, weekday) => between(RESTAURANT_DAY, hour) * RESTAURANT_WEEK[weekday];

const STADIUM_DAY = [[12, 0.3], [14, 0.4], [18, 0.85], [19, 0.95], [22, 0.8]] as const;

/** A show in the early afternoon fills a third of a stadium, one in the evening nearly all of it. */
export const stadiumDemand = (hour: number): number => between(STADIUM_DAY, hour);

/** From 0 up to 1, always the same for the same words: a seed that runs twice makes the same day. */
export function chance(words: string): number {
  const hash = Array.from(words).reduce((h, c) => Math.imul(h ^ (c.codePointAt(0) ?? 0), 16777619), 2166136261);
  // FNV leaves the first bits of short, similar words alike; this spreads them.
  const mixed = Math.imul(hash ^ (hash >>> 15), 2246822507);
  return ((mixed ^ (mixed >>> 13)) >>> 0) / 2 ** 32;
}

export interface Seating<T> {
  readonly place: T;
  /** In hours from midnight: 19.5 is half past seven. */
  readonly hour: number;
}

/**
 * One day of bookings. `opens` and `closes` are hours, the rest is in minutes: a booking can begin
 * every `every`, and keeps its place for `takes`, clearing up included.
 */
export function busyDay<T extends string>(
  places: readonly T[],
  day: { readonly demand: Demand; readonly weekday?: Weekday; readonly opens: number; readonly closes: number; readonly every: number; readonly takes: number; readonly key: string }
): Seating<T>[] {
  const steps = day.takes / day.every;
  const last = day.closes * 60 - day.takes;
  return places.flatMap((place) => {
    const seatings: Seating<T>[] = [];
    for (let at = day.opens * 60; at <= last; ) {
      const taken = Math.min(1, day.demand(at / 60, day.weekday ?? FRIDAY));
      // Whoever sits stays for `steps` of these, so fewer have to begin to keep this share taken.
      const begins = chance(`${day.key} ${place} ${at}`) < taken / (steps - (steps - 1) * taken);
      if (begins) seatings.push({ place, hour: at / 60 });
      at += begins ? day.takes : day.every;
    }
    return seatings;
  });
}
