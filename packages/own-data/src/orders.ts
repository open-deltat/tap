import { sqlstateOf, type DeltaT } from "@open-deltat/client";
import { and, eq, inArray, isNotNull, isNull, lt, sql } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { ulid } from "ulid";
import { tryEach } from "./try-each";
import { orderBookings, orders } from "./tables";

export type Db = PgDatabase<PgQueryResultHKT, Record<string, unknown>>;

export interface Slot {
  readonly calendarId: string;
  readonly start: number;
  readonly end: number;
}

export interface OrderHooks {
  /** What else has to be there before a booking, such as a payment. Asked on every try, so a retry cannot skip it. */
  readonly isReady?: (order: typeof orders.$inferSelect) => Promise<boolean>;
  /** In the same transaction that notes the order as booked, so once and only once. For your own tables only. */
  readonly whenBooked?: (tx: Db, orderId: string, bookingIds: readonly string[]) => Promise<void>;
  /** Before an order that never got booked is deleted. Can run twice after a crash. */
  readonly whenGone?: (orderId: string) => Promise<void>;
}

const HOLD_MS = 10 * 60_000;
const HOUR_MS = 60 * 60_000;

/** Δt's "there is no such hold or booking". */
const isMissing = (err: unknown): boolean => sqlstateOf(err) === "42704";

/**
 * Δt decides who gets the time, your database keeps the rest. Every step can be sent again, and a server
 * that stops between two of them leaves nothing that `tidy` does not finish or remove.
 *
 * Whoever sends an id from outside could be anyone: check that the order is theirs before you call these.
 */
export function createOrders(dt: DeltaT, db: Db, { isReady, whenBooked, whenGone }: OrderHooks = {}) {
  type Time = typeof orderBookings.$inferSelect;
  const timesOf = (orderId: string) => db.select().from(orderBookings).where(eq(orderBookings.orderId, orderId));

  // Δt holds and books an order's times all or none, and `cancel` leaves them alone until that is noted.
  // So until then the first one speaks for every one.
  const span = (t: Time) => ({ start: t.startsAt, end: t.endsAt });
  const isHeld = async (t: Time) => (await dt.holds.get(t.calendarId, span(t))).some((h) => h.id === t.holdId);
  const isBooked = async (t: Time) => (await dt.bookings.get(t.calendarId, span(t))).some((b) => b.id === t.bookingId);

  const noteBooked = (orderId: string, times: readonly Time[]) =>
    db.transaction(async (tx) => {
      const unnoted = and(eq(orders.id, orderId), isNull(orders.bookedAt));
      const [noted] = await tx.update(orders).set({ bookedAt: new Date() }).where(unnoted).returning({ id: orders.id });
      if (noted) await whenBooked?.(tx, orderId, times.map((t) => t.bookingId));
    });

  const settle = async (orderId: string) => {
    const times = await timesOf(orderId);
    const [first] = times;
    // The hold before the booking. The other way round, one booked in between would look like neither.
    if (first && (await isHeld(first))) return;
    if (first && (await isBooked(first))) return noteBooked(orderId, times);
    await whenGone?.(orderId);
    await db.delete(orders).where(and(eq(orders.id, orderId), isNull(orders.bookedAt)));
  };

  const free = async (bookingId: string) => {
    await dt.bookings.cancel(bookingId).catch((err: unknown) => {
      if (!isMissing(err)) throw err;
    });
    await db.update(orderBookings).set({ freedAt: new Date() }).where(eq(orderBookings.bookingId, bookingId));
  };

  return {
    /** Holds every slot or none. Throws Δt's conflict when somebody was faster. */
    async hold(slots: readonly Slot[], holdMs = HOLD_MS): Promise<string> {
      const orderId = ulid();
      const times = slots.map((s) => ({ bookingId: ulid(), holdId: ulid(), orderId, calendarId: s.calendarId, startsAt: s.start, endsAt: s.end }));
      const expiresAt = Date.now() + holdMs;
      await dt.holds.placeMany(times.map((t) => ({ id: t.holdId, resourceId: t.calendarId, start: t.startsAt, end: t.endsAt, expiresAt })));
      await db.transaction(async (tx) => {
        await tx.insert(orders).values({ id: orderId });
        await tx.insert(orderBookings).values(times);
      });
      return orderId;
    },

    /** Adds what you know so far. Answers are added to the ones already there. */
    async save(orderId: string, known: { name?: string; email?: string; answers?: Record<string, string> }): Promise<void> {
      await db
        .update(orders)
        .set({ name: known.name, email: known.email, answers: sql`${orders.answers} || ${JSON.stringify(known.answers ?? {})}::jsonb` })
        .where(eq(orders.id, orderId));
    },

    async book(orderId: string): Promise<"booked" | "incomplete" | "gone"> {
      const [order] = await db.select().from(orders).where(eq(orders.id, orderId));
      const times = await timesOf(orderId);
      const [first] = times;
      if (!order || !first || times.every((t) => t.cancelledAt)) return "gone";
      if (order.bookedAt) return "booked";
      if (!order.name || !order.email || (isReady && !(await isReady(order)))) return "incomplete";
      try {
        await dt.holds.commitMany(times.map((t) => t.holdId), { bookingIds: times.map((t) => t.bookingId) });
      } catch (err) {
        // The holds ran out, or an earlier try booked them and its answer was lost.
        if (!isMissing(err)) throw err;
        if (!(await isBooked(first))) return "gone";
      }
      await noteBooked(orderId, times);
      return "booked";
    },

    /**
     * Gives back the bookings it cancelled. One whose order is not noted as booked yet is left alone.
     * When it throws, they are cancelled all the same, and `tidy` frees their times.
     */
    async cancel(bookingIds: readonly string[]): Promise<string[]> {
      const booked = db.select({ id: orders.id }).from(orders).where(isNotNull(orders.bookedAt));
      const cancelled = await db
        .update(orderBookings)
        .set({ cancelledAt: new Date() })
        .where(and(inArray(orderBookings.bookingId, [...bookingIds]), isNull(orderBookings.cancelledAt), inArray(orderBookings.orderId, booked)))
        .returning({ id: orderBookings.bookingId });
      const ids = cancelled.map((c) => c.id);
      await tryEach(ids, free);
      return ids;
    },

    /** Run this every few minutes. It only looks at what is not settled: orders not booked, times not freed. */
    async tidy(olderThanMs = HOUR_MS): Promise<void> {
      const old = and(isNull(orders.bookedAt), lt(orders.createdAt, new Date(Date.now() - olderThanMs)));
      const unfinished = await db.select({ id: orders.id }).from(orders).where(old);
      const unfreed = await db
        .select({ id: orderBookings.bookingId })
        .from(orderBookings)
        .where(and(isNotNull(orderBookings.cancelledAt), isNull(orderBookings.freedAt)));
      await tryEach([...unfinished.map(({ id }) => () => settle(id)), ...unfreed.map(({ id }) => () => free(id))], (job) => job());
    },
  };
}
