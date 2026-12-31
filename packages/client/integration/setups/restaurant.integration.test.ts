import { describe, expect, test } from "bun:test";
import { CLOSED, connect, from, offline, outcome, people, TAKEN, tally, WEEK } from "./setup";

const db = connect();

/** Two rooms with two tables each, open 17:00 to 1:00 on Friday. */
async function restaurant(bufferAfter: number | null = null) {
  const top = await db.resources.create({ name: "Trattoria" });
  const [inside, terrace] = await db.resources.createMany(["Inside", "Terrace"].map((name) => ({ parentId: top.id, name })));
  const [t1, t2, t3, t4] = (
    await db.resources.createMany([inside, inside, terrace, terrace].map((room, i) => ({ parentId: room.id, name: `Table ${i + 1}`, bufferAfter })))
  ).map((t) => t.id);
  await db.rules.create([{ resourceId: top.id, ...from("fri", 17, 25) }]);
  return { top: top.id, terrace: terrace.id, t1, t2, t3, t4 };
}

describe.skipIf(offline)("a restaurant", () => {
  test("a party of eight needs two tables that others want singly: never one of the two", async () => {
    const r = await restaurant();
    const dinner = from("fri", 19, 21);
    const both = () => db.bookings.create([r.t1, r.t2].map((resourceId) => ({ resourceId, ...dinner })));
    await tally(people(30, (i) => (i % 2 ? both() : db.bookings.create([{ resourceId: r.t2, ...dinner }]))));
    const booked = await db.bookings.getMany([r.t1, r.t2]);
    expect(booked[r.t2]).toHaveLength(1);
    expect([0, 1]).toContain(booked[r.t1].length);
  });

  test("it rains: the terrace closes, and inside goes on", async () => {
    const r = await restaurant();
    const [guest] = await db.bookings.create([{ resourceId: r.t3, ...from("fri", 19, 21) }]);
    await db.rules.create([{ resourceId: r.terrace, ...from("fri", 18, 25), blocking: true }]);
    expect(await outcome(db.bookings.create([{ resourceId: r.t4, ...from("fri", 19, 21) }]))).toBe(CLOSED);
    expect(await outcome(db.bookings.create([{ resourceId: r.t2, ...from("fri", 19, 21) }]))).toBe("ok");
    expect(await db.bookings.get(r.t3)).toEqual([guest]); // who has to be moved inside
  });

  test("a wedding takes the whole place from 18:00: closed for others, and earlier guests keep their table", async () => {
    const r = await restaurant();
    await db.bookings.create([{ resourceId: r.t1, ...from("fri", 17, 18) }]);
    await db.rules.create([{ resourceId: r.top, ...from("fri", 18, 25), blocking: true }]);
    expect(await db.availability.get({ resourceId: r.t1, ...WEEK })).toEqual([]);
    expect(await db.availability.get({ resourceId: r.t2, ...WEEK })).toEqual([from("fri", 17, 18)]);
  });

  test("a table from 23:00 to 0:30 is one evening", async () => {
    const r = await restaurant();
    await db.bookings.create([{ resourceId: r.t1, ...from("fri", 23, 24.5) }]);
    expect(await outcome(db.bookings.create([{ resourceId: r.t1, ...from("sat", 0, 1) }]))).toBe(TAKEN);
    expect(await outcome(db.bookings.create([{ resourceId: r.t1, ...from("sat", 0.5, 1) }]))).toBe("ok");
    expect(await outcome(db.bookings.create([{ resourceId: r.t2, ...from("fri", 24, 26) }]))).toBe(CLOSED);
  });

  test("guests don't turn up: their table goes to one of the ten who wait", async () => {
    const r = await restaurant();
    const [missing] = await db.bookings.create([{ resourceId: r.t1, ...from("fri", 19, 21) }]);
    await db.bookings.cancel(missing.id);
    expect(await tally(people(10, () => db.bookings.create([{ resourceId: r.t1, ...from("fri", 19.5, 21) }])))).toEqual({ ok: 1, [TAKEN]: 9 });
  });

  test("guests want to stay an hour longer: only if nobody comes after them", async () => {
    const r = await restaurant();
    await db.bookings.create([
      { resourceId: r.t1, ...from("fri", 19, 21) },
      { resourceId: r.t2, ...from("fri", 19, 21) },
      { resourceId: r.t2, ...from("fri", 21, 23) },
    ]);
    expect(await outcome(db.bookings.create([{ resourceId: r.t1, ...from("fri", 21, 22) }]))).toBe("ok");
    expect(await outcome(db.bookings.create([{ resourceId: r.t2, ...from("fri", 21, 22) }]))).toBe(TAKEN);
  });

  test("with time to clear the table, staying longer collides with one's own clearing", async () => {
    const r = await restaurant(15 * 60_000);
    await db.bookings.create([{ resourceId: r.t1, ...from("fri", 19, 21) }]);
    expect(await outcome(db.bookings.create([{ resourceId: r.t1, ...from("fri", 21, 22) }]))).toBe(TAKEN);
  });
});
