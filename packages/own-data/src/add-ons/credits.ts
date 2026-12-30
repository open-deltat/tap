import { eq, inArray } from "drizzle-orm";
import { index, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import type { Db } from "../orders";
import { orderBookings } from "../tables";

/** Ten classes paid at once. */
export const creditPacks = pgTable("credit_packs", {
  id: text().primaryKey(),
  owner: text().notNull(),
  credits: integer().notNull(),
  expiresAt: timestamp({ withTimezone: true }),
});

/** What is left of a pack is counted from these. A row goes with its order, so the credit comes back by itself. */
export const creditUses = pgTable(
  "credit_uses",
  {
    bookingId: text().primaryKey().references(() => orderBookings.bookingId, { onDelete: "cascade" }),
    packId: text().notNull().references(() => creditPacks.id),
  },
  (t) => [index().on(t.packId)]
);

/** Call it while the time is held, before `book`. False when the pack has too few left. */
export const spendCredits = async (db: Db, owner: string, packId: string, bookingIds: readonly string[]): Promise<boolean> =>
  db.transaction(async (tx) => {
    // Locked, so that two orders at once cannot both take the last credit.
    const [pack] = await tx.select().from(creditPacks).where(eq(creditPacks.id, packId)).for("update");
    if (!pack || pack.owner !== owner || (pack.expiresAt && pack.expiresAt <= new Date())) return false;
    const spent = await tx.select({ bookingId: creditUses.bookingId }).from(creditUses).where(inArray(creditUses.bookingId, [...bookingIds]));
    const wanted = bookingIds.filter((id) => !spent.some((s) => s.bookingId === id));
    if (wanted.length === 0) return true;
    if ((await tx.$count(creditUses, eq(creditUses.packId, packId))) + wanted.length > pack.credits) return false;
    await tx.insert(creditUses).values(wanted.map((bookingId) => ({ bookingId, packId })));
    return true;
  });
