import { integer, pgTable, text } from "drizzle-orm/pg-core";
import { orders } from "../tables";

/** How many people come. */
export const parties = pgTable("parties", {
  orderId: text().primaryKey().references(() => orders.id, { onDelete: "cascade" }),
  adults: integer().notNull(),
  children: integer().notNull().default(0),
});
