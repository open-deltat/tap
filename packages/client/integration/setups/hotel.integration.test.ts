import { describe, expect, test } from "bun:test";
import { at, connect, nights, offline, outcome, people, TAKEN, tally, WEEK } from "./setup";

const db = connect();

/** Three standard rooms nobody tells apart, always open. */
async function hotel(rooms = 3) {
  const top = await db.resources.create({ name: "Hotel" });
  const standard = await db.resources.create({ parentId: top.id, name: "Standard", capacity: rooms });
  await db.rules.create([{ resourceId: top.id, ...WEEK }]);
  return { top: top.id, standard: standard.id };
}

describe.skipIf(offline)("a hotel", () => {
  test("20 people want the three rooms for the same nights: three get one", async () => {
    const { standard } = await hotel();
    const calls = people(20, () => db.bookings.create([{ resourceId: standard, ...nights("mon", "wed") }]));
    expect((await tally(calls)).ok).toBe(3);
    expect(await db.bookings.get(standard)).toHaveLength(3);
  });

  test("guests leave at 11 and the next arrive at 15 the same day", async () => {
    const { standard } = await hotel(1);
    await db.bookings.create([{ resourceId: standard, ...nights("mon", "wed") }]);
    expect(await outcome(db.bookings.create([{ resourceId: standard, ...nights("wed", "fri") }]))).toBe("ok");
  });

  test("one night in the middle is full, so the whole stay is refused", async () => {
    const { standard } = await hotel();
    await db.bookings.create(people(3, () => ({ resourceId: standard, ...nights("wed", "thu") })));
    expect(await outcome(db.bookings.create([{ resourceId: standard, ...nights("mon", "sat") }]))).not.toBe("ok");
    expect(await outcome(db.bookings.create([{ resourceId: standard, ...nights("mon", "wed") }]))).toBe("ok");
  });

  test("a group wants two rooms and one is left: it gets none, and the one stays on sale", async () => {
    const { standard } = await hotel();
    await db.bookings.create(people(2, () => ({ resourceId: standard, ...nights("mon", "tue") })));
    const pair = people(2, () => ({ resourceId: standard, ...nights("mon", "tue") }));
    expect(await outcome(db.bookings.create(pair))).not.toBe("ok");
    expect(await outcome(db.bookings.create(pair.slice(1)))).toBe("ok");
  });

  test("a burst pipe takes a room away while all are booked: every guest stays, and nobody new comes in", async () => {
    const { standard } = await hotel();
    const booked = await db.bookings.create(people(3, () => ({ resourceId: standard, ...nights("mon", "wed") })));
    expect(await outcome(db.resources.update(standard, { capacity: 2 }))).toBe("ok");
    expect(await db.bookings.get(standard)).toHaveLength(3);
    await db.bookings.cancel(booked[0].id);
    expect(await outcome(db.bookings.create([{ resourceId: standard, ...nights("mon", "wed") }]))).not.toBe("ok");
    await db.bookings.cancel(booked[1].id);
    expect(await outcome(db.bookings.create([{ resourceId: standard, ...nights("mon", "wed") }]))).toBe("ok");
  });

  test("every night has a free room, and no room is free all week", async () => {
    const { top } = await hotel();
    const [r1, r2] = await db.resources.createMany(["101", "102"].map((name) => ({ parentId: top, name })));
    await db.bookings.create([
      { resourceId: r1.id, ...nights("mon", "wed") },
      { resourceId: r2.id, ...nights("wed", "sat") },
    ]);
    const stay = { resourceIds: [r1.id, r2.id], ...nights("mon", "sat"), minDuration: at("sat", 11) - at("mon", 15) };
    expect(await db.availability.getCombined({ ...stay, minAvailable: 1 })).toEqual([nights("mon", "sat")]);
    // Whoever wants to stay in one room is asked for with getMany.
    expect(await db.availability.getMany(stay)).toEqual({ [r1.id]: [], [r2.id]: [] });
  });

  test("a family takes two connecting rooms while others want one of them: never half of it", async () => {
    const { top } = await hotel();
    const rooms = await db.resources.createMany(["201", "202"].map((name) => ({ parentId: top, name })));
    const family = () => db.bookings.create(rooms.map((r) => ({ resourceId: r.id, ...nights("fri", "sun") })));
    const single = (i: number) => db.bookings.create([{ resourceId: rooms[i % 2].id, ...nights("fri", "sun") }]);
    await tally(people(20, (i) => (i % 3 === 0 ? family() : single(i))));
    const booked = await db.bookings.getMany(rooms.map((r) => r.id));
    expect(rooms.map((r) => booked[r.id].length)).toEqual([1, 1]);
  });

  test("two hours to clean the room: nobody arrives sooner", async () => {
    const top = await db.resources.create({ name: "Apartment", bufferAfter: 2 * 3_600_000 });
    await db.rules.create([{ resourceId: top.id, ...WEEK }]);
    await db.bookings.create([{ resourceId: top.id, start: at("mon", 15), end: at("wed", 12) }]);
    expect(await outcome(db.bookings.create([{ resourceId: top.id, start: at("wed", 13), end: at("thu", 11) }]))).toBe(TAKEN);
    expect(await outcome(db.bookings.create([{ resourceId: top.id, start: at("wed", 14), end: at("thu", 11) }]))).toBe("ok");
  });
});
