import { describe, expect, test } from "bun:test";
import { CLOSED, connect, from, offline, outcome, people, TAKEN, tally, WEEK } from "./setup";

const db = connect();

/** Two screens with ten seats each. Seats have no hours: they are open when their screen shows something. */
async function cinema() {
  const top = await db.resources.create({ name: "Cinema" });
  const screens = await db.resources.createMany(["Screen 1", "Screen 2"].map((name) => ({ parentId: top.id, name })));
  const seatsOf = async (parentId: string) => (await db.resources.createMany(people(10, (i) => ({ parentId, name: `A${i + 1}` })))).map((s) => s.id);
  const [one, two] = [await seatsOf(screens[0].id), await seatsOf(screens[1].id)];
  const shows = [from("fri", 17, 19), from("fri", 20, 22)];
  await db.rules.create([
    { resourceId: top.id, ...from("fri", 12, 25) },
    ...screens.flatMap((s) => shows.map((show) => ({ resourceId: s.id, ...show }))),
  ]);
  return { screen1: screens[0].id, one, two };
}
const early = from("fri", 17, 19);
const late = from("fri", 20, 22);

describe.skipIf(offline)("a cinema", () => {
  test("a seat is sold once per show, and only during one", async () => {
    const { one } = await cinema();
    await db.bookings.create([{ resourceId: one[0], ...early }]);
    expect(await outcome(db.bookings.create([{ resourceId: one[0], ...early }]))).toBe(TAKEN);
    expect(await outcome(db.bookings.create([{ resourceId: one[0], ...late }]))).toBe("ok");
    expect(await outcome(db.bookings.create([{ resourceId: one[0], ...from("fri", 19, 20) }]))).toBe(CLOSED);
  });

  test("groups of four want overlapping rows, picked in any order: nobody sits alone, no seat is sold twice", async () => {
    const { one } = await cinema();
    const groups = people(30, (i) => {
      const row = people(4, (n) => one[(i + n) % one.length]);
      return i % 2 ? row : row.toReversed();
    });
    const said = await Promise.all(groups.map((g, i) => outcome(db.bookings.create(g.map((resourceId) => ({ resourceId, ...late, label: `${i}` }))))));
    const sold = Object.values(await db.bookings.getMany(one)).flat();
    expect(new Set(sold.map((b) => b.resourceId)).size).toBe(sold.length);
    expect(sold).toHaveLength(said.filter((s) => s === "ok").length * 4);
    expect(sold.length).toBeGreaterThan(0);
  });

  test("the projector breaks: that screen closes for the late show, the other one goes on", async () => {
    const { screen1, one, two } = await cinema();
    await db.bookings.create([{ resourceId: one[0], ...late }]);
    await db.rules.create([{ resourceId: screen1, ...late, blocking: true }]);
    expect(await outcome(db.bookings.create([{ resourceId: one[1], ...late }]))).toBe(CLOSED);
    expect(await outcome(db.bookings.create([{ resourceId: one[1], ...early }]))).toBe("ok");
    expect(await outcome(db.bookings.create([{ resourceId: two[1], ...late }]))).toBe("ok");
    const refunds = Object.values(await db.bookings.getMany(one, late)).flat();
    expect(refunds).toHaveLength(1);
  });

  test("a show starts an hour later: tickets keep the old time until each is booked again", async () => {
    const { screen1, one } = await cinema();
    const [ticket] = await db.bookings.create([{ resourceId: one[0], ...late }]);
    const moved = from("fri", 21, 23);
    await db.rules.replaceOpenHours(screen1, [early, moved]);
    expect(await db.bookings.get(one[0])).toEqual([ticket]);
    // The old ticket is in the way of its own new time, so it goes first.
    expect(await outcome(db.bookings.create([{ resourceId: one[0], ...moved }]))).toBe(TAKEN);
    await db.bookings.cancel(ticket.id);
    expect(await outcome(db.bookings.create([{ resourceId: one[0], ...moved }]))).toBe("ok");
  });

  test("sold out is an empty answer, and one returned ticket is on sale again", async () => {
    const { one } = await cinema();
    const [first] = await db.bookings.create(one.map((resourceId) => ({ resourceId, ...late })));
    const anySeat = () => db.availability.getCombined({ resourceIds: one, ...from("fri", 20, 22), minAvailable: 1 });
    expect(await anySeat()).toEqual([]);
    await db.bookings.cancel(first.id);
    expect(await anySeat()).toEqual([late]);
    expect(await db.availability.get({ resourceId: one[1], ...WEEK })).toEqual([early]);
  });
});
