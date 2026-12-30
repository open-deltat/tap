import { describe, expect, test } from "bun:test";
import { at, connect, from, offline, outcome, people, TAKEN, tally } from "./setup";

const db = connect();

/** A hall that curtains divide into three. The whole hall is its three parts booked together. */
async function hall() {
  const top = await db.resources.create({ name: "Sports hall" });
  const parts = (await db.resources.createMany(["A", "B", "C"].map((name) => ({ parentId: top.id, name })))).map((p) => p.id);
  await db.rules.create([{ resourceId: top.id, ...from("tue", 8, 22) }]);
  return { top: top.id, parts };
}
const evening = from("tue", 18, 20);

describe.skipIf(offline)("a hall in three parts", () => {
  test("a match wants the whole hall while clubs want thirds of it: either the match or the clubs", async () => {
    const { parts } = await hall();
    const match = () => db.bookings.create(parts.map((resourceId) => ({ resourceId, ...evening, label: "match" })));
    const club = (i: number) => db.bookings.create([{ resourceId: parts[i % 3], ...evening, label: "club" }]);
    await tally(people(40, (i) => (i % 4 ? club(i) : match())));
    const booked = Object.values(await db.bookings.getMany(parts)).flat();
    expect(booked).toHaveLength(3);
    expect(new Set(booked.map((b) => b.label)).size).toBe(1);
  });

  test("booking the hall itself leaves its parts on sale, so the parts are what is sold", async () => {
    const { top, parts } = await hall();
    await db.bookings.create([{ resourceId: top, ...evening }]);
    expect(await outcome(db.bookings.create([{ resourceId: parts[0], ...evening }]))).toBe("ok");
  });

  test("one part is taken: the whole hall is free before and after", async () => {
    const { parts } = await hall();
    await db.bookings.create([{ resourceId: parts[1], ...evening }]);
    expect(await db.availability.getCombined({ resourceIds: parts, ...from("tue", 0, 24) })).toEqual([from("tue", 8, 18), from("tue", 20, 22)]);
  });

  test("a club books every Tuesday of a season, and one is taken: it hears of it before anything is booked", async () => {
    const { top, parts } = await hall();
    const week = 7 * 24 * 3_600_000;
    const season = people(40, (i) => ({ start: at("tue", 18) + i * week, end: at("tue", 20) + i * week }));
    await db.rules.create(season.slice(1).map((s) => ({ resourceId: top, ...s })));
    await db.bookings.create([{ resourceId: parts[0], ...season[23] }]);
    const all = (resourceId: string) => db.bookings.create(season.map((s) => ({ resourceId, ...s })));
    expect(await outcome(all(parts[0]))).toBe(TAKEN);
    expect(await db.bookings.get(parts[0])).toHaveLength(1);
    expect(await outcome(all(parts[1]))).toBe("ok");
  });
});
