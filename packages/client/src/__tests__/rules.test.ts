import { test, expect } from "bun:test";
import type { Sql } from "postgres";
import { chunk } from "../chunk.js";
import { Rules } from "../rules.js";

// replaceOpenHours is the SDK's most destructive compound mutation: three independent wire
// statements with no transaction behind them. Its two documented safety properties, delete only
// non-blocking rules and create the new rules before deleting the old, live in a filter and a
// statement ordering; this recording stub pins both. Same double-cast pattern as bookings.test.ts,
// extended with the `unsafe` method the multi-row INSERT path uses.
type RecordedCall = { query: string; params: unknown[] };

function recordingSql(
  selectRows: Record<string, unknown>[],
  failOn?: (query: string) => boolean
) {
  const calls: RecordedCall[] = [];
  const rows = [...selectRows];
  const record = (query: string, params: unknown[]) => {
    calls.push({ query, params });
    if (failOn && failOn(query)) return Promise.reject(new Error(`stub failure: ${query}`));
    if (query.startsWith("INSERT")) rows.push(...chunk(params, 5).map(([id, resource_id, start, end, blocking]) => ({ id, resource_id, start, end, blocking })));
    if (query.startsWith("DELETE")) rows.splice(rows.findIndex((r) => r.id === params[0]), 1);
    return Promise.resolve(query.startsWith("SELECT") ? [...rows] : []);
  };
  const tagged = (strings: TemplateStringsArray, ...params: unknown[]) =>
    record(strings.join("?").trim(), params);
  const sql = Object.assign(tagged, {
    unsafe: (query: string, params?: unknown[]) => record(query.trim(), params ?? []),
  });
  return { sql: sql as unknown as Sql, calls };
}

const ruleRow = (id: string, blocking: boolean) => ({
  id,
  resource_id: "r1",
  start: 0,
  end: 100,
  blocking,
});

const kind = (call: RecordedCall) => call.query.split(" ")[0];

test("replaceOpenHours deletes only the non-blocking rules", async () => {
  const { sql, calls } = recordingSql([
    ruleRow("nb1", false),
    ruleRow("blk1", true),
    ruleRow("nb2", false),
  ]);

  const created = await new Rules(sql).replaceOpenHours("r1", [
    { start: 10, end: 20 },
    { start: 30, end: 40 },
  ]);

  const deletedIds = calls.filter((c) => kind(c) === "DELETE").flatMap((c) => c.params);
  expect(deletedIds.sort()).toEqual(["nb1", "nb2"]);
  expect(created).toHaveLength(2);
  expect(created.every((r) => !r.blocking && r.resourceId === "r1")).toBe(true);
});

test("replaceOpenHours creates the new rules before deleting the old", async () => {
  const { sql, calls } = recordingSql([ruleRow("nb1", false)]);

  await new Rules(sql).replaceOpenHours("r1", [
    { start: 10, end: 20 },
    { start: 30, end: 40 },
  ]);

  const sequence = calls.map(kind);
  const insertAt = sequence.indexOf("INSERT");
  const deleteAt = sequence.indexOf("DELETE");
  expect(sequence[0]).toBe("SELECT");
  expect(insertAt).toBeGreaterThan(-1);
  expect(deleteAt).toBeGreaterThan(insertAt);
});

test("more hours than the kernel takes at once are written in several statements, all before the old go", async () => {
  const { sql, calls } = recordingSql([ruleRow("nb1", false)]);

  const created = await new Rules(sql).replaceOpenHours("r1", Array.from({ length: 1_001 }, (_, i) => ({ start: i * 10, end: i * 10 + 5 })));

  expect(created).toHaveLength(1_001);
  expect(calls.map(kind)).toEqual(["SELECT", ...Array<string>(11).fill("INSERT"), "DELETE", "SELECT"]);
  expect(calls.filter((c) => kind(c) === "INSERT").map((c) => c.params.length / 5)).toEqual([...Array<number>(10).fill(100), 1]);
});

const openRow = (id: string, start: number, end: number) => ({ id, resource_id: "r1", start, end, blocking: false });

test("replaceOpenHours writes nothing when the hours are what they were", async () => {
  const { sql, calls } = recordingSql([openRow("mon", 10, 20), openRow("tue", 30, 40), ruleRow("blk1", true)]);

  const now = await new Rules(sql).replaceOpenHours("r1", [{ start: 30, end: 40 }, { start: 10, end: 20 }]);

  expect(calls.map(kind)).toEqual(["SELECT"]);
  expect(now.map((r) => r.id)).toEqual(["mon", "tue"]);
});

test("replaceOpenHours a day on creates the new day, deletes the past one and leaves the rest", async () => {
  const { sql, calls } = recordingSql([openRow("mon", 10, 20), openRow("tue", 30, 40), openRow("wed", 50, 60)]);

  const now = await new Rules(sql).replaceOpenHours("r1", [{ start: 30, end: 40 }, { start: 50, end: 60 }, { start: 70, end: 80 }]);

  expect(calls.map(kind)).toEqual(["SELECT", "INSERT", "DELETE", "SELECT"]);
  expect(calls[1]?.params.slice(1)).toEqual(["r1", 70, 80, false]);
  expect(calls[2]?.params).toEqual(["mon"]);
  expect(now.map((r) => r.start)).toEqual([30, 50, 70]);
});

test("replaceOpenHours clears up the same hours stored twice, as a save that stopped halfway leaves them", async () => {
  const { sql, calls } = recordingSql([openRow("a", 10, 20), openRow("b", 10, 20)]);

  const now = await new Rules(sql).replaceOpenHours("r1", [{ start: 10, end: 20 }, { start: 10, end: 20 }]);

  expect(calls.map(kind)).toEqual(["SELECT", "DELETE", "SELECT"]);
  expect(now).toHaveLength(1);
  expect(calls[1]?.params).not.toEqual([now[0]?.id]);
});

test("replaceOpenHours never has two statements under way, so others get a connection in between", async () => {
  const underWay = { now: 0, most: 0 };
  const rows = Array.from({ length: 30 }, (_, i) => openRow(`old${i}`, i * 10, i * 10 + 5));
  const answer = async (query: string) => {
    underWay.now += 1;
    underWay.most = Math.max(underWay.most, underWay.now);
    await Bun.sleep(0);
    underWay.now -= 1;
    return query.startsWith("SELECT") ? rows : [];
  };
  const sql = Object.assign((strings: TemplateStringsArray) => answer(strings.join("?")), { unsafe: answer }) as unknown as Sql;

  await new Rules(sql).replaceOpenHours("r1", Array.from({ length: 250 }, (_, i) => ({ start: i * 10 + 1, end: i * 10 + 6 })));

  expect(underWay.most).toBe(1);
});

test("replaceOpenHours with no segments deletes stale open hours and creates nothing", async () => {
  const { sql, calls } = recordingSql([ruleRow("nb1", false), ruleRow("blk1", true)]);

  const created = await new Rules(sql).replaceOpenHours("r1", []);

  expect(created).toEqual([]);
  const sequence = calls.map(kind);
  expect(sequence).not.toContain("INSERT");
  const deletedIds = calls.filter((c) => kind(c) === "DELETE").flatMap((c) => c.params);
  expect(deletedIds).toEqual(["nb1"]);
});

test("when the create fails, no delete has been issued and the old hours survive", async () => {
  const { sql, calls } = recordingSql(
    [ruleRow("nb1", false)],
    (query) => query.startsWith("INSERT")
  );

  // A single segment exercises the tagged-template INSERT path of Rules.create.
  await expect(
    new Rules(sql).replaceOpenHours("r1", [{ start: 10, end: 20 }])
  ).rejects.toThrow("stub failure");

  expect(calls.map(kind)).not.toContain("DELETE");
});

test("when a delete fails, the new rules were already created", async () => {
  const { sql, calls } = recordingSql(
    [ruleRow("nb1", false), ruleRow("nb2", false)],
    (query) => query.startsWith("DELETE")
  );

  await expect(
    new Rules(sql).replaceOpenHours("r1", [
      { start: 10, end: 20 },
      { start: 30, end: 40 },
    ])
  ).rejects.toThrow("stub failure");

  // Worst case is duplicate open rules that merge in availability, never an empty schedule.
  const sequence = calls.map(kind);
  expect(sequence.indexOf("INSERT")).toBeGreaterThan(-1);
  expect(sequence.indexOf("INSERT")).toBeLessThan(sequence.indexOf("DELETE"));
});
