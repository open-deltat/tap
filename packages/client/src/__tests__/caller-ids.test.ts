import { describe, expect, test } from "bun:test";
import type { Sql } from "postgres";
import { Bookings } from "../bookings.js";
import { Holds } from "../holds.js";
import { Resources } from "../resources.js";

// A caller that stores an id before it sends a write can find out afterwards whether the write
// happened, even when the answer never arrived. These pin that the caller's id is the one on the wire.

type Call = { query: string; params: unknown[] };

// See bookings.test.ts for why the Sql double is a narrow double-cast.
function stubSql(rows: Record<string, unknown>[] = []): { sql: Sql; calls: Call[] } {
  const calls: Call[] = [];
  const record = (query: string, params: unknown[]) => {
    calls.push({ query: query.trim(), params });
    return Promise.resolve(rows);
  };
  const tagged = (strings: TemplateStringsArray, ...params: unknown[]) => record(strings.join("?"), params);
  const sql = Object.assign(tagged, { unsafe: (query: string, params?: unknown[]) => record(query, params ?? []) });
  return { sql: sql as unknown as Sql, calls };
}

const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const span = { resourceId: "r1", start: 0, end: 10 };

describe("holds", () => {
  test("place sends and returns the caller's id", async () => {
    const { sql, calls } = stubSql();
    const hold = await new Holds(sql).place({ ...span, id: "my-hold", expiresAt: 99 });
    expect(hold.id).toBe("my-hold");
    expect(calls[0].params).toEqual(["my-hold", "r1", 0, 10, 99]);
  });

  test("an id left out, or passed as undefined, is made here", async () => {
    const { sql } = stubSql();
    const holds = await new Holds(sql).placeMany([
      { ...span, expiresAt: 99 },
      { ...span, id: undefined, expiresAt: 99 },
    ]);
    for (const hold of holds) expect(hold.id).toMatch(ULID);
  });

  test("commit books under the caller's booking id, with and without a label", async () => {
    const { sql, calls } = stubSql();
    const holds = new Holds(sql);
    expect(await holds.commit("h1", { bookingId: "b1" })).toEqual({ bookingId: "b1" });
    expect(await holds.commit("h2", { bookingId: "b2", label: "x" })).toEqual({ bookingId: "b2" });
    expect(calls.map((c) => c.params)).toEqual([["b1", "h1"], ["b2", "x", "h2"]]);
  });

  test("commitMany pairs each booking id with the hold in the same place", async () => {
    const { sql, calls } = stubSql();
    const done = await new Holds(sql).commitMany(["h1", "h2"], { bookingIds: ["b1", "b2"] });
    expect(done).toEqual({ bookingIds: ["b1", "b2"] });
    expect(calls[0].params).toEqual(["b1", "h1", "b2", "h2"]);
  });

  test("commitMany refuses a different number of ids before it sends anything", async () => {
    const { sql, calls } = stubSql();
    await expect(new Holds(sql).commitMany(["h1", "h2"], { bookingIds: ["b1"] })).rejects.toThrow("2 holds");
    expect(calls).toEqual([]);
  });

  test("find reads one hold by id, or null", async () => {
    const { sql, calls } = stubSql([{ id: "h1", resource_id: "r1", start: "0", end: "10", expires_at: "99" }]);
    expect(await new Holds(sql).find("h1")).toEqual({ ...span, id: "h1", expiresAt: 99 });
    expect(calls).toEqual([{ query: "SELECT * FROM holds WHERE id = ?", params: ["h1"] }]);
    expect(await new Holds(stubSql().sql).find("gone")).toBeNull();
  });
});

test("a resource is made under the caller's id, or one made here", async () => {
  const { sql, calls } = stubSql();
  expect(await new Resources(sql).create({ id: "my-room", name: "Room" })).toMatchObject({ id: "my-room" });
  expect(calls[0].params[0]).toBe("my-room");
  expect((await new Resources(sql).create({ name: "Room" })).id).toMatch(ULID);
});

describe("bookings", () => {
  test("create uses the caller's ids and makes the missing ones", async () => {
    const { sql, calls } = stubSql();
    const [mine, made] = await new Bookings(sql).create([{ ...span, id: "b1" }, span]);
    expect(mine.id).toBe("b1");
    expect(made.id).toMatch(ULID);
    expect(calls[0].params[0]).toBe("b1");
  });

  test("find reads one booking by id, or null", async () => {
    const { sql, calls } = stubSql([{ id: "b1", resource_id: "r1", start: "0", end: "10", label: null }]);
    expect(await new Bookings(sql).find("b1")).toEqual({ ...span, id: "b1", label: null });
    expect(calls).toEqual([{ query: "SELECT * FROM bookings WHERE id = ?", params: ["b1"] }]);
    expect(await new Bookings(stubSql().sql).find("gone")).toBeNull();
  });
});
