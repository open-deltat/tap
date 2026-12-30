import { and, eq, isNull } from "drizzle-orm";
import { pgTable, text, timestamp } from "drizzle-orm/pg-core";
import type { Db } from "../orders";
import { orderBookings } from "../tables";

/** One for every seat or place. */
export const tickets = pgTable("tickets", {
  bookingId: text().primaryKey().references(() => orderBookings.bookingId, { onDelete: "cascade" }),
  code: text().notNull().unique(),
  holder: text(), // who sits there, where that matters: a passenger, a child on a course
  usedAt: timestamp({ withTimezone: true }),
});

export const giveTickets = async (tx: Db, bookingIds: readonly string[]): Promise<void> => {
  await tx.insert(tickets).values(bookingIds.map((bookingId) => ({ bookingId, code: crypto.randomUUID() })));
};

/** At the door. Of two people with the same ticket, one gets in; a cancelled one gets nobody in. */
export const useTicket = async (db: Db, code: string): Promise<boolean> =>
  db.transaction(async (tx) => {
    const [ticket] = await tx
      .select({ cancelledAt: orderBookings.cancelledAt })
      .from(tickets)
      .innerJoin(orderBookings, eq(orderBookings.bookingId, tickets.bookingId))
      .where(eq(tickets.code, code))
      .for("update");
    if (!ticket || ticket.cancelledAt) return false;
    const used = await tx.update(tickets).set({ usedAt: new Date() }).where(and(eq(tickets.code, code), isNull(tickets.usedAt))).returning({ code: tickets.code });
    return used.length === 1;
  });
