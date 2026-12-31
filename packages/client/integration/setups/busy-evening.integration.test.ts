import { describe, expect, test } from "bun:test";
import { busyDay, restaurantDemand } from "../../../shared/src/busy-hours";
import { CLOSED, at, connect, from, offline, outcome, people, TAKEN, tally } from "./setup";

const db = connect();

const HOUR = 3_600_000;
const FRIDAY = 5;
const TABLES = 30;
/** Dinner is an hour and a half, and then the table is cleared for half an hour. */
const STAY = 1.5;
const CLEARING = 0.5;
const dinner = (hour: number) => from("fri", hour, hour + STAY);
/** When somebody can ask for a table, every half hour until the kitchen closes. */
const TIMES = Array.from({ length: 19 }, (_, i) => 11 + i / 2);

/** A restaurant with thirty tables, open from 11 to 22 on Friday. */
async function restaurant(): Promise<string[]> {
  const top = await db.resources.create({ name: "Trattoria" });
  const tables = await db.resources.createMany(people(TABLES, (i) => ({ parentId: top.id, name: `Table ${i + 1}`, bufferAfter: CLEARING * HOUR })));
  await db.rules.create([{ resourceId: top.id, ...from("fri", 11, 22) }]);
  return tables.map((t) => t.id);
}

/** The same place with its Friday booked already, the way Fridays are. */
async function bookedOut(): Promise<string[]> {
  const tables = await restaurant();
  const day = busyDay(tables.map((_, i) => `${i}`), { demand: restaurantDemand, weekday: FRIDAY, opens: 11, closes: 22, every: 30, takes: (STAY + CLEARING) * 60, key: "friday" });
  await db.bookings.create(day.flatMap(({ place, hour }) => (tables[Number(place)] ? [{ resourceId: tables[Number(place)], ...dinner(hour) }] : [])));
  return tables;
}

/** The tables somebody could have for dinner at `hour`: cleared again before the next party, or before it closes. */
async function freeAt(tables: string[], hour: number): Promise<string[]> {
  const { start, end } = dinner(hour);
  const cleared = Math.min(end + CLEARING * HOUR, at("fri", 22));
  const free = await db.availability.getMany({ resourceIds: tables, start, end: cleared });
  return tables.filter((t) => free[t]?.some((s) => s.start <= start && s.end >= cleared));
}

/** One party looks what is free, asks for a table, and looks again when somebody was faster. */
async function comes(tables: string[], hour: number, party: number): Promise<"seated" | "went home"> {
  const free = await freeAt(tables, hour);
  if (free.length === 0) return "went home";
  const said = await outcome(db.bookings.create([{ resourceId: free[party % free.length], ...dinner(hour) }]));
  if (said !== "ok" && said !== TAKEN) throw new Error(`not an answer to a guest: ${said}`);
  return said === "ok" ? "seated" : comes(tables, hour, party);
}

describe.skipIf(offline)("a busy evening", () => {
  test("a whole Friday, everybody who wants the same time at once: seven is full, four is not, and only the full hours send people home", async () => {
    const tables = await restaurant();
    const wentHome: number[] = [];
    for (const hour of TIMES) {
      // A table is taken for four of these half hours, so a quarter of the demand is new people.
      const parties = Math.round((restaurantDemand(hour, FRIDAY) * TABLES) / 4);
      const said = await Promise.all(people(parties, (party) => comes(tables, hour, party)));
      if (said.includes("went home")) wentHome.push(hour);
    }

    expect(await freeAt(tables, 19)).toEqual([]);
    expect((await freeAt(tables, 15.5)).length).toBeGreaterThan(TABLES / 2);
    expect(Math.min(...wentHome)).toBeGreaterThanOrEqual(18);
    expect(wentHome).toContain(19.5);

    const booked = await db.bookings.getMany(tables);
    for (const table of tables) {
      const starts = booked[table].map((b) => b.start).sort((a, b) => a - b);
      expect(starts.every((start, i) => i === 0 || start - starts[i - 1] >= (STAY + CLEARING) * HOUR)).toBe(true);
    }
  }, 60_000);

  test("seven is full: nobody gets in at seven, and the nearest free time around it is one that can be booked", async () => {
    const tables = await bookedOut();
    expect(await freeAt(tables, 19)).toEqual([]);
    expect(await tally(tables.map((resourceId) => db.bookings.create([{ resourceId, ...dinner(19) }])))).toEqual({ [TAKEN]: TABLES });

    const nearest = await TIMES.toSorted((a, b) => Math.abs(a - 19) - Math.abs(b - 19)).reduce<Promise<{ hour: number; table: string } | null>>(
      async (found, hour) => (await found) ?? (([table]) => (table ? { hour, table } : null))(await freeAt(tables, hour)),
      Promise.resolve(null)
    );
    if (!nearest) throw new Error("the whole Friday is full");
    expect(await outcome(db.bookings.create([{ resourceId: nearest.table, ...dinner(nearest.hour) }]))).toBe("ok");
  });

  test("one party cancels at seven, and exactly one of the fifty who wait gets the table", async () => {
    const tables = await bookedOut();
    const booked = await db.bookings.getMany(tables);
    const seven = Object.values(booked).flat().find((b) => b.start === at("fri", 19));
    if (!seven) throw new Error("nobody begins at seven");
    await db.bookings.cancel(seven.id);
    expect(await freeAt(tables, 19)).toEqual([seven.resourceId]);
    expect(await tally(people(50, () => db.bookings.create([{ resourceId: seven.resourceId, ...dinner(19) }])))).toEqual({ ok: 1, [TAKEN]: 49 });
  });

  test("the last table goes before the kitchen closes", async () => {
    const [table] = await restaurant();
    expect(await outcome(db.bookings.create([{ resourceId: table, ...dinner(21) }]))).toBe(CLOSED);
    expect(await outcome(db.bookings.create([{ resourceId: table, ...dinner(20.5) }]))).toBe("ok");
  });
});
