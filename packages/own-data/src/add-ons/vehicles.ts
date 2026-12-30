import { index, pgTable, text } from "drizzle-orm/pg-core";
import { orders } from "../tables";

/** The car that comes. Looked up by its plate at the barrier or in the workshop. */
export const vehicles = pgTable(
  "vehicles",
  {
    orderId: text().primaryKey().references(() => orders.id, { onDelete: "cascade" }),
    plate: text().notNull(),
    model: text(),
  },
  (t) => [index().on(t.plate)]
);
