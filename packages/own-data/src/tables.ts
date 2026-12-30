import { bigint, index, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

/** What people read about a calendar. Its hours and what is taken are in Δt. */
export const calendars = pgTable("calendars", {
  id: text().primaryKey(), // the calendar's id in Δt
  title: text().notNull(),
  priceCents: integer(),
  currency: text(),
});

/** One person's visit or purchase: a haircut, or four seats together. */
export const orders = pgTable("orders", {
  id: text().primaryKey(),
  name: text(),
  email: text(),
  answers: jsonb().$type<Record<string, string>>().notNull().default({}),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  bookedAt: timestamp({ withTimezone: true }), // empty until Δt has booked every time of it
});

/** The times an order takes, one for each booking in Δt. */
export const orderBookings = pgTable(
  "order_bookings",
  {
    bookingId: text().primaryKey(),
    holdId: text().notNull(), // Δt refuses a booking that has the id of its hold
    orderId: text().notNull().references(() => orders.id, { onDelete: "cascade" }),
    calendarId: text().notNull(),
    startsAt: bigint({ mode: "number" }).notNull(),
    endsAt: bigint({ mode: "number" }).notNull(),
    cancelledAt: timestamp({ withTimezone: true }),
    freedAt: timestamp({ withTimezone: true }), // when Δt gave a cancelled time back
  },
  (t) => [index().on(t.orderId), index().on(t.calendarId, t.startsAt)]
);
