import { describe, expect, test } from "bun:test";
import { CLOSED, connect, from, offline, outcome, people, tally } from "./setup";

const db = connect();
const evening = from("wed", 18, 19);

/** A studio whose classes have twelve places each and are open only while they take place. */
async function studio() {
  const top = await db.resources.create({ name: "Studio" });
  const [yoga, boxing] = await db.resources.createMany(["Yoga", "Boxing"].map((name) => ({ parentId: top.id, name, capacity: 12 })));
  await db.rules.create([
    { resourceId: top.id, ...from("wed", 6, 22) },
    { resourceId: yoga.id, ...evening },
    { resourceId: boxing.id, ...evening },
  ]);
  return { yoga: yoga.id, boxing: boxing.id };
}

describe.skipIf(offline)("a gym", () => {
  test("40 people want twelve places: twelve get one", async () => {
    const { yoga } = await studio();
    expect((await tally(people(40, () => db.bookings.create([{ resourceId: yoga, ...evening }])))).ok).toBe(12);
  });

  test("the trainer is ill: the class closes, and all twelve are there to be told", async () => {
    const { yoga, boxing } = await studio();
    await db.bookings.create(people(12, (i) => ({ resourceId: yoga, ...evening, label: `${i}` })));
    await db.rules.create([{ resourceId: yoga, ...evening, blocking: true }]);
    const booked = await db.bookings.get(yoga, evening);
    expect(new Set(booked.map((b) => b.label)).size).toBe(12);
    for (const { id } of booked) await db.bookings.cancel(id);
    expect(await outcome(db.bookings.create([{ resourceId: yoga, ...evening }]))).toBe(CLOSED);
    expect(await outcome(db.bookings.create([{ resourceId: boxing, ...evening }]))).toBe("ok");
  });

  test("one of twelve cancels: exactly one of those waiting moves up", async () => {
    const { yoga } = await studio();
    const [first] = await db.bookings.create(people(12, () => ({ resourceId: yoga, ...evening })));
    await db.bookings.cancel(first.id);
    expect((await tally(people(15, () => db.bookings.create([{ resourceId: yoga, ...evening }])))).ok).toBe(1);
  });

  test("two classes under one studio don't know of each other: the room they share is booked with them", async () => {
    const { yoga, boxing } = await studio();
    expect(await outcome(db.bookings.create([{ resourceId: yoga, ...evening }]))).toBe("ok");
    expect(await outcome(db.bookings.create([{ resourceId: boxing, ...evening }]))).toBe("ok");

    const room = await db.resources.create({ name: "Room 1" });
    await db.rules.create([{ resourceId: room.id, ...from("wed", 6, 22) }]);
    const plan = () => db.bookings.create([{ resourceId: room.id, ...evening }]);
    expect((await tally([plan(), plan()])).ok).toBe(1);
  });

  test("a class gets more places after it was full", async () => {
    const { yoga } = await studio();
    await db.bookings.create(people(12, () => ({ resourceId: yoga, ...evening })));
    await db.resources.update(yoga, { capacity: 15 });
    expect((await tally(people(10, () => db.bookings.create([{ resourceId: yoga, ...evening }])))).ok).toBe(3);
  });
});
