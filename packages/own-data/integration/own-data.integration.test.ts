/** Needs a running Δt (DELTAT_INTEGRATION_PORT, DELTAT_INTEGRATION_PASSWORD). Postgres runs inside the test. */
import { PGlite } from "@electric-sql/pglite";
import { DeltaT } from "@open-deltat/client";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import * as credits from "../src/add-ons/credits";
import * as parties from "../src/add-ons/parties";
import * as payments from "../src/add-ons/payments";
import * as rentals from "../src/add-ons/rentals";
import * as services from "../src/add-ons/services";
import * as ticketing from "../src/add-ons/tickets";
import * as vehicles from "../src/add-ons/vehicles";
import { createOrders } from "../src/orders";
import * as tables from "../src/tables";

const PORT = process.env.DELTAT_INTEGRATION_PORT;
const HOUR = 3_600_000;
const T0 = Date.UTC(2036, 0, 7, 9);
const { orders, orderBookings } = tables;
const { tickets, giveTickets, useTicket } = ticketing;

describe.skipIf(!PORT)("own data beside a live Δt", () => {
  const dt = new DeltaT({ host: "127.0.0.1", port: Number(PORT), password: process.env.DELTAT_INTEGRATION_PASSWORD ?? "deltat", database: `own_${Date.now()}` });
  const db = drizzle(new PGlite(), { casing: "snake_case" });
  const anna = { name: "Anna", email: "anna@example.com" };

  beforeAll(async () => {
    const schema = { ...tables, ...credits, ...parties, ...payments, ...rentals, ...services, ...ticketing, ...vehicles };
    const migration = await generateMigration(generateDrizzleJson({}), generateDrizzleJson(schema, undefined, undefined, "snake_case"));
    for (const statement of migration) await db.execute(statement);
  });
  afterAll(() => dt.close());

  const seats = async (count: number) => {
    const made = await Promise.all(Array.from({ length: count }, (_, i) => dt.resources.create({ name: `Seat ${i}` })));
    await dt.rules.create(made.map((r) => ({ resourceId: r.id, start: T0, end: T0 + HOUR })));
    return made.map((r) => ({ calendarId: r.id, start: T0, end: T0 + HOUR }));
  };
  const taken = async (slots: { calendarId: string }[]) => Object.values(await dt.bookings.getMany(slots.map((s) => s.calendarId))).flat();
  /** Δt clears holds that ran out every few seconds. */
  const runOut = async (slot: { calendarId: string; start: number; end: number }) => {
    while ((await dt.holds.get(slot.calendarId, slot)).length > 0) await Bun.sleep(200);
  };
  const bookingsOf =(orderId: string) => db.select().from(orderBookings).where(eq(orderBookings.orderId, orderId));

  test("several seats are one order, and each gets a ticket exactly once", async () => {
    const flow = createOrders(dt, db, { whenBooked: (tx, _order, ids) => giveTickets(tx, ids) });
    const slots = await seats(3);
    const id = await flow.hold(slots);
    expect(await flow.book(id)).toBe("incomplete");
    await flow.save(id, { ...anna, answers: { diet: "none" } });
    await flow.save(id, { answers: { aisle: "yes" } });
    expect(await Promise.all([flow.book(id), flow.book(id)])).toEqual(["booked", "booked"]);

    expect(await taken(slots)).toHaveLength(3);
    const [order] = await db.select().from(orders).where(eq(orders.id, id));
    expect(order).toMatchObject({ ...anna, answers: { diet: "none", aisle: "yes" } });
    const given = await db.select().from(tickets);
    expect(given.map((t) => t.bookingId).sort()).toEqual((await bookingsOf(id)).map((b) => b.bookingId).sort());
  });

  test("a group gets every seat or none", async () => {
    const flow = createOrders(dt, db);
    const slots = await seats(3);
    await flow.hold(slots.slice(1, 2));
    await expect(flow.hold(slots)).rejects.toThrow();
    // The seats beside the taken one are still free for somebody else.
    await flow.hold([slots[0], slots[2]].filter((s) => s !== undefined));
  });

  test("a booking whose answer was lost is found again, by the next try and by tidy", async () => {
    const lost = { ...dt.holds, commitMany: async (...args: Parameters<typeof dt.holds.commitMany>) => {
      await dt.holds.commitMany(...args);
      throw new Error("the line broke");
    }, get: dt.holds.get.bind(dt.holds), placeMany: dt.holds.placeMany.bind(dt.holds) };
    const broken = createOrders({ holds: lost, bookings: dt.bookings } as unknown as DeltaT, db);
    const flow = createOrders(dt, db);
    const slots = await seats(2);
    const [again, tidied] = await Promise.all(slots.map((s) => broken.hold([s])));
    if (!again || !tidied) throw new Error("two orders were held");
    for (const id of [again, tidied]) {
      await broken.save(id, anna);
      await expect(broken.book(id)).rejects.toThrow("the line broke");
    }
    expect(await flow.book(again)).toBe("booked");
    await flow.tidy(-1000);
    const [order] = await db.select().from(orders).where(eq(orders.id, tidied));
    expect(order?.bookedAt).not.toBeNull();
    expect(await taken(slots)).toHaveLength(2);
  });

  test("an order nobody finished is released and removed, even when another one fails", async () => {
    const released: string[] = [];
    const slots = await seats(2);
    const [bad, good] = await Promise.all(slots.map((s) => createOrders(dt, db).hold([s], 300)));
    if (!bad || !good) throw new Error("two orders were held");
    const flow = createOrders(dt, db, {
      whenGone: async (id) => {
        if (id === bad) throw new Error("the provider refused");
        released.push(id);
      },
    });
    await Promise.all(slots.map(runOut));
    await flow.save(good, anna);
    expect(await flow.book(good)).toBe("gone");
    await expect(flow.tidy(-1000)).rejects.toThrow(AggregateError);
    expect(released).toEqual([good]);
    expect((await db.select().from(orders)).map((o) => o.id)).not.toContain(good);
    await createOrders(dt, db).tidy(-1000);
  }, 30_000);

  test("cancelling one seat frees it, voids its ticket and keeps the others", async () => {
    const flow = createOrders(dt, db, { whenBooked: (tx, _order, ids) => giveTickets(tx, ids) });
    const slots = await seats(2);
    const id = await flow.hold(slots);
    const [first, second] = (await bookingsOf(id)).map((b) => b.bookingId);
    if (!first || !second) throw new Error("two seats were held");
    expect(await flow.cancel([first])).toEqual([]); // not booked yet
    await flow.save(id, anna);
    await flow.book(id);
    expect(await flow.cancel([first])).toEqual([first]);
    expect(await flow.cancel([first])).toEqual([]);

    expect((await taken(slots)).map((b) => b.id)).toEqual([second]);
    const code = async (bookingId: string) => (await db.select().from(tickets).where(eq(tickets.bookingId, bookingId)))[0]?.code ?? "";
    expect(await useTicket(db, await code(first))).toBe(false);
    expect(await useTicket(db, await code(second))).toBe(true);
    expect(await useTicket(db, await code(second))).toBe(false);
  });

  test("a cancellation that stopped halfway is finished by tidy", async () => {
    const flow = createOrders(dt, db);
    const [slot] = await seats(1);
    if (!slot) throw new Error("one seat was made");
    const id = await flow.hold([slot]);
    await flow.save(id, anna);
    await flow.book(id);
    const deaf = { cancel: () => Promise.reject(new Error("the line broke")), get: dt.bookings.get.bind(dt.bookings) };
    const ids = (await bookingsOf(id)).map((b) => b.bookingId);
    await expect(createOrders({ holds: dt.holds, bookings: deaf } as unknown as DeltaT, db).cancel(ids)).rejects.toThrow();
    expect(await taken([slot])).toHaveLength(1);
    await flow.tidy();
    expect(await taken([slot])).toHaveLength(0);
    expect(await flow.book(id)).toBe("gone");
  });

  test("a pack is never overspent, and only its owner can use it", async () => {
    const flow = createOrders(dt, db);
    await db.insert(credits.creditPacks).values({ id: "pack", owner: "anna", credits: 2 });
    const held = await Promise.all((await seats(3)).map(async (s) => (await bookingsOf(await flow.hold([s]))).map((b) => b.bookingId)));
    expect(await credits.spendCredits(db, "ben", "pack", held[0] ?? [])).toBe(false);
    const spent = await Promise.all(held.map((ids) => credits.spendCredits(db, "anna", "pack", ids)));
    expect(spent.filter(Boolean)).toHaveLength(2);
    expect(await credits.spendCredits(db, "anna", "pack", held[spent.indexOf(true)] ?? [])).toBe(true); // sent again
  });

  test("money is collected for what was booked and released for what was not", async () => {
    const log: string[] = [];
    const provider = { collect: async (id: string) => void log.push(`collect ${id}`), release: async (id: string) => void log.push(`release ${id}`) };
    const flow = createOrders(dt, db, {
      isReady: async (order) => (await db.$count(payments.payments, eq(payments.payments.orderId, order.id))) > 0,
      whenGone: (id) => payments.releasePayments(db, provider, id),
    });
    const [a, b] = await seats(2);
    if (!a || !b) throw new Error("two seats were made");
    const booked = await flow.hold([a]);
    const left = await flow.hold([b], 300);
    await flow.save(booked, anna);
    expect(await flow.book(booked)).toBe("incomplete");
    await db.insert(payments.payments).values([booked, left].map((orderId, i) => ({ id: `pay_${i}`, orderId, amountCents: 1200, currency: "EUR" })));
    expect(await flow.book(booked)).toBe("booked");
    await runOut(b);
    await flow.tidy(-1000);
    await payments.collectPayments(db, provider);
    await payments.collectPayments(db, provider);
    expect(log).toEqual(["release pay_1", "collect pay_0"]);
  }, 30_000);
});
