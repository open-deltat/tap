import { integer, pgTable, primaryKey, text } from "drizzle-orm/pg-core";
import { orders } from "../tables";

/** What a customer picks before a time: a cut and a colour. Their minutes together make the slot. */
export const services = pgTable("services", {
  id: text().primaryKey(),
  title: text().notNull(),
  minutes: integer().notNull(),
  priceCents: integer().notNull(),
  currency: text().notNull(),
});

export const orderServices = pgTable(
  "order_services",
  {
    orderId: text().notNull().references(() => orders.id, { onDelete: "cascade" }),
    serviceId: text().notNull().references(() => services.id),
    priceCents: integer().notNull(), // as agreed that day, whatever the list says later
  },
  (t) => [primaryKey({ columns: [t.orderId, t.serviceId] })]
);
