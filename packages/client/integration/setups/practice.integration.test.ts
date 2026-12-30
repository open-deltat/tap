import { describe, expect, test } from "bun:test";
import { expandRecurrence } from "../../src/index.js";
import { at, CLOSED, connect, from, offline, outcome, people, TAKEN, tally, WEEK } from "./setup";

const db = connect();

/** Weber works Monday and Tuesday mornings, Kaya and Lind on Mondays; the X-ray room is open with the practice. */
async function practice() {
  const top = await db.resources.create({ name: "Practice" });
  const [weber, kaya, lind, xray] = await db.resources.createMany(
    ["Dr. Weber", "Dr. Kaya", "Dr. Lind", "X-ray room"].map((name) => ({ parentId: top.id, name }))
  );
  await db.rules.create([
    { resourceId: top.id, ...from("mon", 7, 19) },
    { resourceId: top.id, ...from("tue", 7, 19) },
    { resourceId: weber.id, ...from("mon", 8, 12) },
    { resourceId: weber.id, ...from("tue", 8, 12) },
    { resourceId: kaya.id, ...from("mon", 8, 12) },
    { resourceId: lind.id, ...from("mon", 8, 12) },
  ]);
  return { top: top.id, weber: weber.id, kaya: kaya.id, lind: lind.id, xray: xray.id };
}
const free = (resourceId: string) => db.availability.get({ resourceId, ...WEEK });

describe.skipIf(offline)("a practice with several doctors", () => {
  test("a doctor is ill in the morning: only theirs closes, and the patient who had booked is still there to call", async () => {
    const p = await practice();
    const [patient] = await db.bookings.create([{ resourceId: p.weber, ...from("mon", 9, 10) }]);
    const [ill] = await db.rules.create([{ resourceId: p.weber, ...from("mon", 0, 24), blocking: true }]);

    expect(await free(p.weber)).toEqual([from("tue", 8, 12)]);
    expect(await free(p.kaya)).toEqual([from("mon", 8, 12)]);
    expect(await outcome(db.bookings.create([{ resourceId: p.weber, ...from("mon", 10, 11) }]))).toBe(CLOSED);
    expect(await db.bookings.get(p.weber, from("mon", 0, 24))).toEqual([patient]);

    await db.rules.delete(ill.id); // better by noon
    expect(await free(p.weber)).toEqual([from("mon", 8, 9), from("mon", 10, 12), from("tue", 8, 12)]);
  });

  test("a doctor adds a Saturday: the practice opens first, and then everybody without hours of their own is open too", async () => {
    const p = await practice();
    const saturday = from("sat", 9, 13);
    expect(await outcome(db.rules.create([{ resourceId: p.weber, ...saturday }]))).toBe(CLOSED);
    await db.rules.create([
      { resourceId: p.top, ...saturday },
      { resourceId: p.weber, ...saturday },
    ]);
    expect(await free(p.weber)).toContainEqual(saturday);
    expect(await free(p.kaya)).toEqual([from("mon", 8, 12)]);
    expect(await free(p.xray)).toContainEqual(saturday);
  });

  test("two doctors need the X-ray room at the same time: one patient gets it, and the other's doctor stays free", async () => {
    const p = await practice();
    const visits = [p.weber, p.kaya].map((doctor) => db.bookings.create([doctor, p.xray].map((resourceId) => ({ resourceId, ...from("mon", 9, 10) }))));
    expect(await tally(visits)).toEqual({ ok: 1, [TAKEN]: 1 });
    const bookings = await db.bookings.getMany([p.weber, p.kaya, p.xray]);
    expect(bookings[p.xray]).toHaveLength(1);
    expect(bookings[p.weber].length + bookings[p.kaya].length).toBe(1);
  });

  test("40 people want the last hour with whoever is free: three get it, one per doctor", async () => {
    const p = await practice();
    const doctors = [p.weber, p.kaya, p.lind];
    const anyone = async (person: number) => {
      for (const i of doctors.keys()) {
        const resourceId = doctors[(person + i) % doctors.length];
        if ((await outcome(db.bookings.create([{ resourceId, ...from("mon", 11, 12) }]))) === "ok") return resourceId;
      }
      return null;
    };
    const got = (await Promise.all(people(40, anyone))).filter((doctor) => doctor !== null);
    expect(got.toSorted()).toEqual(doctors.toSorted());
  });

  test("two free hours in a row can be one hour each with two doctors", async () => {
    const p = await practice();
    await db.bookings.create([
      { resourceId: p.weber, ...from("mon", 10, 12) },
      { resourceId: p.kaya, ...from("mon", 8, 10) },
    ]);
    const doctors = { resourceIds: [p.weber, p.kaya], ...from("mon", 0, 24), minDuration: 4 * 3_600_000 };
    expect(await db.availability.getCombined({ ...doctors, minAvailable: 1 })).toEqual([from("mon", 8, 12)]);
    // Somebody who wants one doctor for all of it asks for each doctor's own free time.
    expect(await db.availability.getMany(doctors)).toEqual({ [p.weber]: [], [p.kaya]: [] });
  });

  test("the practice closes for a holiday: nobody can be booked, whoever has hours of their own", async () => {
    const p = await practice();
    await db.rules.create([{ resourceId: p.top, ...from("mon", 0, 24), blocking: true }]);
    for (const id of [p.weber, p.kaya, p.lind, p.xray]) {
      expect(await outcome(db.bookings.create([{ resourceId: id, ...from("mon", 9, 10) }]))).toBe(CLOSED);
    }
    expect(await free(p.weber)).toEqual([from("tue", 8, 12)]);
  });

  test("the practice closes while a patient is typing their name: the held appointment can still be booked", async () => {
    const p = await practice();
    const hold = await db.holds.place({ resourceId: p.weber, ...from("mon", 9, 10), expiresAt: Date.now() + 60_000 });
    await db.rules.create([{ resourceId: p.top, ...from("mon", 0, 24), blocking: true }]);
    expect(await outcome(db.holds.commit(hold.id))).toBe("ok");
  });

  test("six weekly treatments where one week is taken: none is booked, and the five others go in at once", async () => {
    const top = await db.resources.create({ name: "Physiotherapy" });
    const week = 7 * 24 * 3_600_000;
    const visits = people(6, (i) => ({ resourceId: top.id, start: at("mon", 9) + i * week, end: at("mon", 10) + i * week }));
    await db.rules.create(visits.map((v) => ({ ...v, end: v.end + 3_600_000 })));
    await db.bookings.create([visits[3]]);
    expect(await outcome(db.bookings.create(visits))).toBe(TAKEN);
    expect(await db.bookings.get(top.id)).toHaveLength(1);
    expect(await outcome(db.bookings.create(visits.filter((_, i) => i !== 3)))).toBe("ok");
  });

  test("a patient moves to another doctor: the new time is booked before the old one is given up", async () => {
    const p = await practice();
    const [old] = await db.bookings.create([{ resourceId: p.weber, ...from("mon", 9, 10) }]);
    await db.bookings.create([{ resourceId: p.kaya, ...from("mon", 9, 10) }]);
    expect(await outcome(db.bookings.create([{ resourceId: p.kaya, ...from("mon", 9, 10) }]))).toBe(TAKEN);
    expect(await db.bookings.get(p.weber)).toEqual([old]);
    await db.bookings.create([{ resourceId: p.lind, ...from("mon", 9, 10) }]);
    await db.bookings.cancel(old.id);
    expect(await free(p.weber)).toEqual([from("mon", 8, 12), from("tue", 8, 12)]);
  });

  test("a doctor leaves for good: close, tell the patients, then delete, because deleting takes the appointments along", async () => {
    const p = await practice();
    const [patient] = await db.bookings.create([{ resourceId: p.weber, ...from("mon", 9, 10) }]);
    await db.rules.create([{ resourceId: p.weber, ...WEEK, blocking: true }]);
    expect(await outcome(db.bookings.create([{ resourceId: p.weber, ...from("tue", 9, 10) }]))).toBe(CLOSED);
    expect(await db.bookings.get(p.weber)).toEqual([patient]);

    expect(await outcome(db.resources.delete(p.weber))).toBe("ok");
    expect(await db.bookings.get(p.weber)).toEqual([]);
    expect(await outcome(db.resources.delete(p.top))).toBe("23503"); // the practice still has the others
  });

  test("the night on call when the clocks change lasts 13 hours in October and 11 in March", async () => {
    const doctor = await db.resources.create({ name: "On call" });
    const hoursOnCall = async (saturday: string) => {
      const [night] = expandRecurrence({ daysOfWeek: [6], startTime: "20:00", endTime: "08:00", fromDate: saturday, toDate: saturday, timeZone: "Europe/Berlin" });
      await db.rules.create([{ ...night, resourceId: doctor.id }]);
      const around = { start: night.start - 24 * 3_600_000, end: night.end + 24 * 3_600_000 };
      return (await db.availability.get({ resourceId: doctor.id, ...around })).map((s) => (s.end - s.start) / 3_600_000);
    };
    expect(await hoursOnCall("2036-10-25")).toEqual([13]);
    expect(await hoursOnCall("2036-03-29")).toEqual([11]);
  });
});
