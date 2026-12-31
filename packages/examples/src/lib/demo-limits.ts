import { z } from "zod";
import { createRateLimiter } from "./rate-limit";

// What one visitor may book on the demos. They need no account and share one deltat with everybody's
// real calendars, so what they can write there is kept to what somebody trying a demo does.

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

export const DEMO_LIMITS = {
  /** Seats, tables or people in one booking. */
  together: 20,
  shortestMinutes: 5,
  longestDays: 62,
  daysAhead: 120,
  labelLength: 120,
  /** Bookings and holds of one visitor in ten minutes, and of all visitors in an hour. */
  perVisitor: 200,
  everybody: 5_000,
} as const;

/** A time on whole minutes, of a length that somebody would book, not long ago and not years ahead. */
const Time = z
  .object({ start: z.number().int().multipleOf(MINUTE_MS), end: z.number().int().multipleOf(MINUTE_MS) })
  .refine(({ start, end }) => end - start >= DEMO_LIMITS.shortestMinutes * MINUTE_MS, `Book at least ${DEMO_LIMITS.shortestMinutes} minutes.`)
  .refine(({ start, end }) => end - start <= DEMO_LIMITS.longestDays * DAY_MS, `Book at most ${DEMO_LIMITS.longestDays} days.`)
  .refine(({ start }) => start >= Date.now() - DAY_MS && start <= Date.now() + DEMO_LIMITS.daysAhead * DAY_MS, `Book within the next ${DEMO_LIMITS.daysAhead} days.`);

const Id = z.string().min(1).max(64);
const Label = z.string().max(DEMO_LIMITS.labelLength).optional();
const TOO_MANY = `Book at most ${DEMO_LIMITS.together} at once.`;

export const DemoSlot = z.object({ resourceId: Id, label: Label }).and(Time);
export const DemoSlots = z.array(DemoSlot).min(1).max(DEMO_LIMITS.together, TOO_MANY);
/** What is held is what is booked afterwards, so the same rules. */
export const DemoHold = z.object({ places: z.array(Id).min(1).max(DEMO_LIMITS.together, TOO_MANY) }).and(Time);
export const DemoSeats = z
  .object({ seatIds: z.array(Id).min(1).max(DEMO_LIMITS.together, TOO_MANY), label: Label, calendar: z.object({ resourceId: Id, label: z.string().max(400) }).optional() })
  .and(Time);

/** Opening hours by weekday, 0 = Sunday. Whether the times make sense is weekProblem's to say. */
export const DemoWeek = z.record(z.string(), z.array(z.object({ start: z.string().max(5), end: z.string().max(5) })).max(6, "Enter at most 6 blocks a day."));

export type DemoSlot = z.infer<typeof DemoSlot>;

/** What a visitor sent, checked. What is wrong with it comes back as one plain sentence. */
export function readDemo<T>(schema: z.ZodType<T>, input: unknown): T {
  const read = schema.safeParse(input);
  if (read.success) return read.data;
  throw new Error(read.error.issues[0]?.message ?? "That can't be booked.");
}

export function createDemoBudget(now: () => number = Date.now) {
  const perVisitor = createRateLimiter({ limit: DEMO_LIMITS.perVisitor, windowMs: 10 * MINUTE_MS, now });
  const everybody = createRateLimiter({ limit: DEMO_LIMITS.everybody, windowMs: HOUR_MS, now });
  /** Takes `count` from the visitor's budget and from everybody's, or throws what to tell them. */
  return (visitor: string, count: number): void => {
    if (!perVisitor.check(visitor, count).allowed) throw new Error("That was a lot of bookings. Try again in ten minutes.");
    if (!everybody.check("all", count).allowed) throw new Error("The demos are very busy just now. Try again in an hour.");
  };
}

// On globalThis, so that the pages and the live connection (server.ts) count together.
const shared = globalThis as typeof globalThis & { __deltatDemoBudget?: ReturnType<typeof createDemoBudget> };
export const demoBudget = (shared.__deltatDemoBudget ??= createDemoBudget());
