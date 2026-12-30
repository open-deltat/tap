import { and, eq, isNotNull } from "drizzle-orm";
import { index, integer, pgTable, text } from "drizzle-orm/pg-core";
import type { Db } from "../orders";
import { orders } from "../tables";
import { tryEach } from "../try-each";

/** Reserved while the time is held, collected once it is booked, released if it never is. */
export const payments = pgTable(
  "payments",
  {
    id: text().primaryKey(), // the payment provider's
    orderId: text().notNull().references(() => orders.id, { onDelete: "cascade" }),
    amountCents: integer().notNull(),
    currency: text().notNull(),
    state: text({ enum: ["reserved", "collected"] }).notNull().default("reserved"),
  },
  (t) => [index().on(t.orderId)]
);

/** Both have to be safe to repeat, as they are with Stripe: a crash can come right after either. */
export interface Provider {
  readonly collect: (paymentId: string) => Promise<void>;
  readonly release: (paymentId: string) => Promise<void>;
}

/** After `book`, and every few minutes for those a stopped server left behind. */
export async function collectPayments(db: Db, provider: Provider): Promise<void> {
  const due = await db
    .select({ id: payments.id })
    .from(payments)
    .innerJoin(orders, eq(orders.id, payments.orderId))
    .where(and(eq(payments.state, "reserved"), isNotNull(orders.bookedAt)));
  await tryEach(due, async ({ id }) => {
    await provider.collect(id);
    await db.update(payments).set({ state: "collected" }).where(eq(payments.id, id));
  });
}

/** For `whenGone`. */
export async function releasePayments(db: Db, provider: Provider, orderId: string): Promise<void> {
  const reserved = await db.select({ id: payments.id }).from(payments).where(and(eq(payments.orderId, orderId), eq(payments.state, "reserved")));
  for (const { id } of reserved) await provider.release(id);
}
