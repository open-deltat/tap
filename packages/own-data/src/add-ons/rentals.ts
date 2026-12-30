import { integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { orderBookings } from "../tables";

/** Something that leaves the house and has to come back. */
export const rentals = pgTable("rentals", {
  bookingId: text().primaryKey().references(() => orderBookings.bookingId, { onDelete: "cascade" }),
  depositCents: integer(),
  handedOverAt: timestamp({ withTimezone: true }),
  returnedAt: timestamp({ withTimezone: true }),
  damage: text(),
});
