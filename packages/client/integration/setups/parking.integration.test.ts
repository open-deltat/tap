import { describe, expect, test } from "bun:test";
import { at, CLOSED, connect, from, offline, outcome, people, tally, WEEK } from "./setup";

const db = connect();

/** A garage that never closes: floors, and zones with places nobody tells apart. */
async function garage() {
  const top = await db.resources.create({ name: "Garage" });
  const [ground, roof] = await db.resources.createMany(["Ground floor", "Roof"].map((name) => ({ parentId: top.id, name })));
  const [short, electric] = await db.resources.createMany([
    { parentId: ground.id, name: "Zone A", capacity: 20 },
    { parentId: ground.id, name: "Charging", capacity: 2 },
  ]);
  const [sunny] = await db.resources.createMany([{ parentId: roof.id, name: "Zone R", capacity: 20 }]);
  await db.rules.create([{ resourceId: top.id, ...WEEK }]);
  return { roof: roof.id, short: short.id, electric: electric.id, sunny: sunny.id };
}

describe.skipIf(offline)("a car park", () => {
  test("two chargers, and thirty cars that want one", async () => {
    const g = await garage();
    expect((await tally(people(30, () => db.bookings.create([{ resourceId: g.electric, ...from("mon", 9, 11) }])))).ok).toBe(2);
    expect(await outcome(db.bookings.create([{ resourceId: g.short, ...from("mon", 9, 11) }]))).toBe("ok");
  });

  test("a car that stays from Monday to Friday takes a place on every day between", async () => {
    const g = await garage();
    await db.bookings.create(people(2, () => ({ resourceId: g.electric, start: at("mon", 8), end: at("fri", 18) })));
    expect(await outcome(db.bookings.create([{ resourceId: g.electric, ...from("wed", 3, 4) }]))).not.toBe("ok");
    expect(await outcome(db.bookings.create([{ resourceId: g.electric, ...from("fri", 18, 19) }]))).toBe("ok");
  });

  test("snow on the roof: that floor closes with everything on it", async () => {
    const g = await garage();
    await db.rules.create([{ resourceId: g.roof, ...from("tue", 0, 24), blocking: true }]);
    expect(await outcome(db.bookings.create([{ resourceId: g.sunny, ...from("tue", 9, 10) }]))).toBe(CLOSED);
    expect(await outcome(db.bookings.create([{ resourceId: g.sunny, start: at("mon", 9), end: at("wed", 9) }]))).toBe(CLOSED);
    expect(await outcome(db.bookings.create([{ resourceId: g.short, ...from("tue", 9, 10) }]))).toBe("ok");
  });

  test("half an hour between two cars is only sold as half an hour", async () => {
    const g = await garage();
    await db.bookings.create([
      ...people(2, () => ({ resourceId: g.electric, ...from("mon", 9, 11) })),
      ...people(2, () => ({ resourceId: g.electric, ...from("mon", 11.5, 13) })),
    ]);
    const between = { resourceId: g.electric, ...from("mon", 9, 13) };
    expect(await db.availability.get(between)).toEqual([from("mon", 11, 11.5)]);
    expect(await db.availability.get({ ...between, minDuration: 3_600_000 })).toEqual([]);
  });
});
