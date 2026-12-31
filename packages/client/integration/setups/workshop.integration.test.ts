import { describe, expect, test } from "bun:test";
import { at, CLOSED, connect, from, offline, outcome, people, TAKEN, tally, WEEK } from "./setup";

const db = connect();
const make = async (name: string, hours: readonly { start: number; end: number }[], parentId?: string) => {
  const { id } = await db.resources.create({ name, parentId });
  if (hours.length) await db.rules.create(hours.map((h) => ({ resourceId: id, ...h })));
  return id;
};
const office = (["mon", "tue", "wed", "thu", "fri"] as const).map((day) => from(day, 8, 18));

describe.skipIf(offline)("a garage, a salon and a film crew", () => {
  test("a car stays on the lift overnight: the lift is always open, only the mechanic has hours", async () => {
    const workshop = await make("Workshop", office);
    const inside = await make("Lift with the workshop's hours", [], workshop);
    const night = { start: at("tue", 16), end: at("wed", 10) };
    expect(await outcome(db.bookings.create([{ resourceId: inside, ...night }]))).toBe(CLOSED);

    const lift = await make("Lift", [WEEK]);
    const mechanic = await make("Mechanic", office);
    const job = [
      { resourceId: lift, ...night },
      { resourceId: mechanic, ...from("tue", 16, 18) },
      { resourceId: mechanic, ...from("wed", 8, 10) },
    ];
    expect(await outcome(db.bookings.create(job))).toBe("ok");
    expect(await outcome(db.bookings.create([{ resourceId: mechanic, ...from("tue", 10, 12) }]))).toBe("ok");
  });

  test("the part arrives late and the job needs another day, which somebody has booked: nothing changes", async () => {
    const lift = await make("Lift", [WEEK]);
    await db.bookings.create([
      { resourceId: lift, start: at("mon", 8), end: at("tue", 18) },
      { resourceId: lift, start: at("wed", 8), end: at("wed", 18) },
    ]);
    expect(await outcome(db.bookings.create([{ resourceId: lift, start: at("tue", 18), end: at("thu", 18) }]))).toBe(TAKEN);
    expect(await db.bookings.get(lift)).toHaveLength(2);
  });

  test("while the colour works, the hairdresser cuts somebody else's hair", async () => {
    const stylist = await make("Stylist", [from("sat", 9, 14)]);
    const colour = [from("sat", 10, 10.5), from("sat", 11, 11.5)].map((s) => ({ resourceId: stylist, ...s }));
    expect(await outcome(db.bookings.create(colour))).toBe("ok");
    expect(await db.availability.get({ resourceId: stylist, ...from("sat", 10, 11.5) })).toEqual([from("sat", 10.5, 11)]);
    expect(await outcome(db.bookings.create([{ resourceId: stylist, ...from("sat", 10.5, 11) }]))).toBe("ok");
  });

  test("a stylist and one of two chairs: 20 people at once, and never a stylist without a chair", async () => {
    const stylists = await Promise.all(people(3, (i) => make(`Stylist ${i}`, [from("sat", 9, 14)])));
    const { id: chairs } = await db.resources.create({ name: "Chairs", capacity: 2 });
    await db.rules.create([{ resourceId: chairs, ...from("sat", 9, 14) }]);
    await tally(people(20, (i) => db.bookings.create([stylists[i % 3], chairs].map((resourceId) => ({ resourceId, ...from("sat", 10, 11) })))));
    const booked = await db.bookings.getMany([...stylists, chairs]);
    expect(booked[chairs]).toHaveLength(2);
    expect(stylists.flatMap((s) => booked[s])).toHaveLength(2);
  });

  test("camera, van and sound engineer come from three owners: all of them for the shoot, or none", async () => {
    const [camera, van, sound] = await Promise.all(["Camera", "Van", "Sound"].map((name) => make(name, [WEEK])));
    const shoot = { start: at("thu", 7), end: at("sat", 20) };
    const crew = [camera, van, sound].map((resourceId) => ({ resourceId, ...shoot }));
    await db.bookings.create([{ resourceId: van, ...from("fri", 12, 13) }]);
    expect(await outcome(db.bookings.create(crew))).toBe(TAKEN);
    expect(await db.availability.getCombined({ resourceIds: [camera, van, sound], ...shoot, minDuration: 24 * 3_600_000 })).toEqual([
      { start: at("thu", 7), end: at("fri", 12) },
      { start: at("fri", 13), end: at("sat", 20) },
    ]);
  });

  test("the customer goes silent while everything is held: it all frees itself together", async () => {
    const [camera, van] = await Promise.all(["Camera", "Van"].map((name) => make(name, [WEEK])));
    const shoot = from("thu", 7, 20);
    await db.holds.placeMany([camera, van].map((resourceId) => ({ resourceId, ...shoot, expiresAt: Date.now() + 1_500 })));
    expect(await outcome(db.bookings.create([{ resourceId: van, ...shoot }]))).toBe(TAKEN);
    await Bun.sleep(2_000);
    expect(await outcome(db.bookings.create([camera, van].map((resourceId) => ({ resourceId, ...shoot }))))).toBe("ok");
  });
});
