/**
 * What demo/app/docs/_content/guides/nested-resources.md promises about resources inside resources,
 * and the order the TypeScript quickstart opens them in, against a real deltat. Change both together.
 *
 * Run locally:  DELTAT_INTEGRATION_PORT=5433 bun test packages/client/integration/
 */
import { afterAll, describe, expect, test } from "bun:test";
import { ulid } from "ulid";
import { DeltaT, sqlstateOf } from "../src/index.js";

const PORT = process.env.DELTAT_INTEGRATION_PORT;
const db = new DeltaT({
  host: process.env.DELTAT_INTEGRATION_HOST ?? "127.0.0.1",
  port: Number(PORT || 5433),
  database: `it_${ulid()}`,
  password: process.env.DELTAT_INTEGRATION_PASSWORD ?? "deltat",
});
afterAll(() => db.close());

const hour = 3_600_000;
const monday = Date.UTC(2036, 0, 7);
const tuesday = monday + 24 * hour;
const end = tuesday + 24 * hour;
const on = (day: number, from: number, to: number) => ({ start: day + from * hour, end: day + to * hour });
const free = (resourceId: string) => db.availability.get({ resourceId, start: monday, end });
const refusal = (call: Promise<unknown>) => call.then(() => "accepted", sqlstateOf);

async function practice() {
  const top = await db.resources.create({ name: "Practice" });
  const weber = await db.resources.create({ parentId: top.id, name: "Dr. Weber" });
  const kaya = await db.resources.create({ parentId: top.id, name: "Dr. Kaya" });
  const xray = await db.resources.create({ parentId: top.id, name: "X-ray room" });
  await db.rules.create([
    { resourceId: top.id, ...on(monday, 7, 19) },
    { resourceId: top.id, ...on(tuesday, 7, 19) },
    { resourceId: weber.id, ...on(monday, 8, 12) },
    { resourceId: kaya.id, ...on(tuesday, 13, 18) },
  ]);
  return { top: top.id, weber: weber.id, kaya: kaya.id, xray: xray.id };
}

describe.skipIf(!PORT)("resources inside resources", () => {
  test("a child has its own hours, or its parent's when it has none", async () => {
    const p = await practice();
    expect(await free(p.weber)).toEqual([on(monday, 8, 12)]);
    expect(await free(p.xray)).toEqual([on(monday, 7, 19), on(tuesday, 7, 19)]);
  });

  test("hours for a child are refused until a level above it is open then", async () => {
    const stadium = await db.resources.create({ name: "Stadium" });
    const section = await db.resources.create({ parentId: stadium.id });
    const seat = await db.resources.create({ parentId: section.id });
    expect(await refusal(db.rules.create([{ resourceId: seat.id, ...on(monday, 8, 12) }]))).toBe("23514");
    await db.rules.create([{ resourceId: stadium.id, ...on(monday, 8, 12) }]);
    expect(await free(seat.id)).toEqual([on(monday, 8, 12)]);
    expect(await refusal(db.rules.create([{ resourceId: seat.id, ...on(monday, 11, 14) }]))).toBe("23514");
    expect(await refusal(db.rules.create([{ resourceId: seat.id, ...on(monday, 9, 11) }]))).toBe("accepted");
  });

  test("closing the parent closes its children, booking it does not", async () => {
    const p = await practice();
    await db.bookings.create([{ resourceId: p.top, ...on(monday, 8, 9) }]);
    expect(await free(p.weber)).toEqual([on(monday, 8, 12)]);
    await db.rules.create([{ resourceId: p.top, ...on(monday, 10, 11), blocking: true }]);
    expect(await free(p.weber)).toEqual([on(monday, 8, 10), on(monday, 11, 12)]);
  });

  test("a booking on the parent refuses new hours below it at that time", async () => {
    const p = await practice();
    await db.bookings.create([{ resourceId: p.top, ...on(monday, 8, 9) }]);
    expect(await refusal(db.rules.create([{ resourceId: p.xray, ...on(monday, 7, 10) }]))).toBe("23514");
    expect(await refusal(db.rules.create([{ resourceId: p.xray, ...on(monday, 9, 10) }]))).toBe("accepted");
  });

  test("booking a child leaves its parent free", async () => {
    const p = await practice();
    await db.bookings.create([{ resourceId: p.weber, ...on(monday, 8, 9) }]);
    expect(await free(p.top)).toEqual([on(monday, 7, 19), on(tuesday, 7, 19)]);
  });

  test("a child keeps its own hours when the parent's get shorter", async () => {
    const p = await practice();
    await db.rules.replaceOpenHours(p.top, [on(monday, 7, 10)]);
    expect(await free(p.weber)).toEqual([on(monday, 8, 12)]);
  });

  test("one question answers when anyone is free, or everyone", async () => {
    const p = await practice();
    const window = { start: monday, end };
    expect(await db.availability.getCombined({ resourceIds: [p.weber, p.kaya], ...window, minAvailable: 1 })).toEqual([
      on(monday, 8, 12),
      on(tuesday, 13, 18),
    ]);
    expect(await db.availability.getCombined({ resourceIds: [p.weber, p.xray], ...window })).toEqual([on(monday, 8, 12)]);
  });

  test("a doctor and a room are booked together or not at all", async () => {
    const p = await practice();
    const both = [p.weber, p.xray].map((resourceId) => ({ resourceId, ...on(monday, 9, 10) }));
    await db.bookings.create([{ resourceId: p.xray, ...on(monday, 9, 10) }]);
    expect(await refusal(db.bookings.create(both))).toBe("40001");
    expect(await free(p.weber)).toEqual([on(monday, 8, 12)]);
  });

  test("50 levels fit, as the guide says", async () => {
    let parentId = (await db.resources.create({})).id;
    await db.rules.create([{ resourceId: parentId, ...on(monday, 8, 12) }]);
    for (let level = 2; level <= 50; level++) parentId = (await db.resources.create({ parentId })).id;
    expect(await free(parentId)).toEqual([on(monday, 8, 12)]);
  });
});
