import { describe, expect, spyOn, test } from "bun:test";
import type { DeltaT } from "@open-deltat/client";
import type { SearchQuery } from "../calendar-search";
import { listingsDocument, openSigningKey } from "../network-publish";
import { openBookableRegistry } from "../public-bookables";
import { allDay, standIns, withTheDay } from "../search-day";
import { searchExamples, type SearchExampleId } from "../search-examples";
import type { Slot } from "../slots";
import { tmpPath } from "./meeting-fixtures";

const HOUR = 3_600_000;
/** Wednesday 7 January 2026, 10:17:23 in Berlin. */
const NOW = Date.UTC(2026, 0, 7, 9, 17, 23);
const berlin = (day: number, hour: number) => Date.UTC(2026, 0, day, 0) + (hour - 1) * HOUR;
const THURSDAY: SearchQuery = { lat: 50.94, lon: 6.96, km: 10, kind: null, maxPriceCents: null, people: null, day: "2026-01-08", days: 1, from: "00:00", to: "24:00" };

const TREE: Record<string, { parentId: string | null; name: string }> = {
  chen: { parentId: null, name: "Dr. Sarah Chen" },
  bella: { parentId: null, name: "Bella Cucina" },
  patio: { parentId: "bella", name: "Patio" },
  p1: { parentId: "patio", name: "P1" },
  p3: { parentId: "patio", name: "P3" },
  screen1: { parentId: null, name: "Screen 1" },
  a1: { parentId: "screen1", name: "A1" },
  a2: { parentId: "screen1", name: "A2" },
  screen2: { parentId: null, name: "Screen 2" },
  b1: { parentId: "screen2", name: "B1" },
};
const ROOTS: Partial<Record<SearchExampleId, string[]>> = { availability: ["chen"], restaurant: ["bella"], cinema: ["screen1", "screen2"] };

/** The examples' own tenant, whose free time the test decides. */
function setup(free: Record<string, Slot[]>) {
  const node = (id: string) => ({ id, ...TREE[id], capacity: 1, bufferAfter: null });
  const dt = {
    resources: {
      find: async (id: string) => (id in TREE ? node(id) : null),
      get: async ({ parentId }: { parentId: string }) => Object.keys(TREE).filter((id) => TREE[id]?.parentId === parentId).map(node),
    },
    availability: { getMany: async ({ resourceIds }: { resourceIds: string[] }) => Object.fromEntries(resourceIds.map((id) => [id, free[id] ?? []])) },
  } as unknown as DeltaT;
  const deps = { dt, idsOf: async (id: SearchExampleId) => ROOTS[id] ?? null, now: () => NOW };
  return { deps, search: (query: Partial<SearchQuery> = {}, zone = "Europe/Berlin") => searchExamples(deps, { ...THURSDAY, ...query }, zone) };
}

const open = (from: number, to: number): Slot => ({ start: berlin(8, from), end: berlin(8, to) });
const hours = (times: readonly Slot[] | undefined) => (times ?? []).map((t) => (t.start - berlin(8, 0)) / HOUR);

describe("examples in the search", () => {
  test("their times are the free ones their own page offers, and say where to open them", async () => {
    const { search } = setup({ chen: [open(9, 10), open(11, 11.5)] });
    const [doctor] = await search({ kind: "health" });
    expect(hours(doctor?.times)).toEqual([9, 9.5, 11]);
    expect(doctor).toMatchObject({ id: "availability", name: "Dr. Sarah Chen", kind: "health/doctor", priceCents: null });
    expect(doctor?.times[0]).toEqual({ start: berlin(8, 9), end: berlin(8, 9.5), on: "chen" });
  });

  test("a table has to be large enough by itself, seats add up", async () => {
    const { search } = setup({ bella: [open(11, 13)], p1: [open(11, 13)], p3: [open(11, 12.5)], screen1: [open(14, 16.5)], a1: [open(14, 16.5)], a2: [open(14, 16.5)] });
    expect(hours((await search({ kind: "food" }))[0]?.times)).toEqual([11, 11.5]);
    expect(hours((await search({ kind: "food", people: 4 }))[0]?.times)).toEqual([11]);
    expect(await search({ kind: "food", people: 5 })).toEqual([]);
    expect(hours((await search({ kind: "culture", people: 2 }))[0]?.times)).toEqual([14]);
    expect(await search({ kind: "culture", people: 3 })).toEqual([]);
  });

  test("a taken time is not there, and two screens that begin together are one time", async () => {
    const show = open(18, 20.5);
    const { search } = setup({ screen1: [show], screen2: [show, open(21, 23.5)], a1: [], a2: [], b1: [show] });
    const [cinema] = await search({ kind: "culture" });
    expect(cinema?.times).toEqual([{ ...show, on: "screen2" }]);
  });

  test("hours go by the visitor's clock, and nothing past is offered", async () => {
    const { search } = setup({ chen: [{ start: berlin(7, 9), end: berlin(7, 12) }, open(9, 17)] });
    expect(hours((await search({ kind: "health", from: "09:00", to: "10:00" }, "Asia/Tokyo"))[0]?.times)).toEqual([]);
    expect(hours((await search({ kind: "health", from: "17:00", to: "18:00" }, "Asia/Tokyo"))[0]?.times)).toEqual([9, 9.5]);
    expect((await search({ kind: "health", day: "2026-01-07" }))[0]?.times[0]?.start).toBe(berlin(7, 10.5));
  });

  test("only what was asked for: no example for a tennis court, none dearer than the price", async () => {
    const all = { chen: [open(9, 17)], bella: [open(11, 22)], p1: [open(11, 22)], screen1: [open(14, 16.5)], a1: [open(14, 16.5)] };
    const { search } = setup(all);
    expect(await search({ kind: "sport/tennis-court" })).toEqual([]);
    expect((await search()).map((h) => h.id)).toEqual(["restaurant", "cinema", "availability"]);
    expect((await search({ maxPriceCents: 1_000 })).map((h) => h.id)).toEqual(["restaurant", "availability"]);
  });

  test("one that cannot be read is left out, and the others stay", async () => {
    const { deps } = setup({ chen: [open(9, 17)] });
    const quiet = spyOn(console, "error").mockImplementation(() => {});
    const found = await searchExamples({ ...deps, idsOf: async (id) => (id === "cinema" ? Promise.reject(new Error("down")) : (ROOTS[id] ?? null)) }, THURSDAY, "Europe/Berlin");
    expect(found.map((h) => h.id)).toEqual(["availability"]);
    quiet.mockRestore();
  });
});

const REAL = { id: "court", km: 2 };
const answer = (hits: object[] = [], elsewhere: object[] = []) => ({ hits, elsewhere, farther: 0 }) as unknown as Parameters<typeof standIns>[0];

describe("examples and real places", () => {
  test("examples step back as soon as one real place matches, here or on another server, and are not even read", async () => {
    const { search } = setup({ chen: [open(9, 17)] });
    const examples = await search();
    expect((await standIns(answer(), async () => examples)).examples).toBe(examples);
    for (const real of [answer([REAL]), answer([], [REAL])]) {
      const page = await standIns(real, () => Promise.reject(new Error("read for nothing")));
      expect(page).toEqual({ real, examples: [] });
    }
  });

  test("the published listings know nothing of them", async () => {
    const { deps, search } = setup({ chen: [open(9, 17)] });
    expect((await search()).length).toBeGreaterThan(0);
    const registry = openBookableRegistry(tmpPath("examples-not-published"));
    const key = await openSigningKey(tmpPath("examples-key"));
    const document = await listingsDocument({ dt: deps.dt, registry, key, address: "https://delt.at", name: "Δt", assistants: true, operatorsOnly: false, now: () => NOW });
    expect(document.listings).toEqual([]);
    expect(registry.list()).toEqual([]);
  });
});

describe("the rest of the day", () => {
  test("is asked for only around some hours", () => {
    expect(allDay({ ...THURSDAY, from: "14:00", to: "18:00" })).toEqual(THURSDAY);
    expect(allDay({ ...THURSDAY, days: 7, from: "14:00" })).toEqual({ ...THURSDAY, days: 7 });
    expect(allDay(THURSDAY)).toBeNull();
  });

  test("what is free in the asked hours is never crowded out by what is free at another time", () => {
    const hit = (id: string, km: number, times: number[]) => ({ id, km, times });
    const merged = withTheDay(answer([hit("far", 9, [14])]), answer([hit("a", 1, [9]), hit("b", 2, [9]), hit("far", 9, [9, 14])]), 2);
    expect(merged.hits).toEqual([hit("a", 1, [9]), hit("far", 9, [9, 14])] as unknown as typeof merged.hits);
  });
});
