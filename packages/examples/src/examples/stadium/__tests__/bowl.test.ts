import { describe, expect, test } from "bun:test";
import { BOX_RING, cellUnder, PROFILE, rowOf, SEAT_TOTAL, seatPlace, SECTIONS, sectionPlaces, sectionUnder, shareOut, surfaceHeight, withNeighbours } from "../bowl";
import { END, locate, pointAt, rowLength, START, walk } from "../oval";
import { sectionName, TIERS } from "../structure";

const around = Array.from({ length: 97 }, (_, i) => START + (i / 97) * (END - START));

describe("the plan", () => {
  test("a point leads back to its direction and depth", () => {
    for (const theta of around)
      for (const depth of [0, 12.5, 40, 68]) {
        const { x, z } = pointAt(theta, depth);
        const back = locate(x, z);
        expect(back.theta).toBeCloseTo(theta, 6);
        expect(back.depth).toBeCloseTo(depth, 6);
      }
  });

  test("the curve has no gap and no corner where two arcs meet", () => {
    for (const theta of around) {
      const [a, b] = [pointAt(theta, 0), pointAt(walk(theta, 0.001, 0), 0)];
      expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeCloseTo(0.001, 6);
    }
  });

  test("walking a length arrives after that length", () => {
    for (const metres of [0, 1, 80, 300]) expect(rowLength(START, walk(START, metres, 20), 20)).toBeCloseTo(metres, 6);
  });

  test("the pitch fits inside with room to spare", () => {
    for (const x of [-52.5, 0, 52.5]) for (const z of [-34, 0, 34]) expect(locate(x, z).depth).toBeLessThan(-4);
  });
});

describe("the stands", () => {
  test("every place the seed sells is a seat, and no more", () => {
    expect(SECTIONS).toHaveLength(131 + 8);
    TIERS.forEach((tier, ring) => expect(SECTIONS.filter((s) => s.ring === ring).reduce((n, s) => n + s.capacity, 0)).toBe(tier.places));
    expect(SEAT_TOTAL).toBe(66_008);
    for (const s of SECTIONS) expect(s.rowCounts.reduce((a, b) => a + b, 0)).toBe(s.capacity);
  });

  test("the blocks have their real numbers", () => {
    const names = SECTIONS.map((s) => sectionName(s.ring, s.idx));
    const numbers = [101, 201, 301].flatMap((first, ring) => Array.from({ length: TIERS[ring].sections }, (_, i) => `Block ${first + i}`));
    expect(names.slice(0, 131)).toEqual(numbers);
  });

  test("seats are a seat's width apart, in every section", () => {
    for (const s of SECTIONS.filter((x) => !x.isBox))
      for (const p of sectionPlaces(s)) {
        expect(p.width).toBeGreaterThan(0.4);
        expect(p.width).toBeLessThan(0.62);
      }
  });

  test("blocks of a row stand side by side all the way round, but for the two ways in to the pitch", () => {
    for (const ring of [0, 1, 2])
      for (let row = 0; row < PROFILE[ring].rows; row++) {
        const depth = PROFILE[ring].depth + row * PROFILE[ring].tread;
        const parts = SECTIONS.filter((s) => s.ring === ring)
          .flatMap((s) => s.parts.filter((p) => row >= p.first && row <= p.last))
          .sort((a, b) => a.from - b.from);
        const gaps = parts.map((p, i) => rowLength(p.to, i + 1 < parts.length ? parts[i + 1].from : parts[0].from + (END - START), depth));
        expect(Math.min(...gaps)).toBeGreaterThan(-0.1);
        expect(gaps.filter((gap) => gap > 0.1)).toHaveLength(ring === 0 && row < 13 ? 2 : 0);
      }
  });

  test("each tier begins above and behind the one below", () => {
    const [lower, club, upper, box] = PROFILE;
    for (const [below, over] of [[lower, club], [club, box], [box, upper]] as const) {
      expect(over.depth).toBeGreaterThanOrEqual(below.depth + below.rows * below.tread);
      expect(over.height).toBeGreaterThanOrEqual(below.height + below.rows * below.rise);
    }
  });

  test("the point under a seat leads back to that seat", () => {
    for (const s of SECTIONS)
      for (const cell of [0, Math.floor(s.capacity / 2), s.capacity - 1]) {
        const p = seatPlace(s, cell);
        const { theta, depth } = locate(p.x, p.z);
        expect(sectionUnder(theta, depth)?.index).toBe(s.index);
        expect(cellUnder(s, theta, depth)).toBe(cell);
        if (s.ring !== BOX_RING) expect(surfaceHeight(depth)).toBeGreaterThan(p.y);
      }
  });

  test("rows count up from the pitch", () => {
    expect(rowOf(SECTIONS[0], 0)).toEqual({ row: 0, place: 0 });
    expect(rowOf(SECTIONS[0], SECTIONS[0].rowCounts[0])).toEqual({ row: 1, place: 0 });
  });

  test("a stand's neighbours are in its own tier, round the corner too", () => {
    for (const s of SECTIONS) {
      const [own, before, after] = withNeighbours(s);
      expect(own).toBe(s);
      expect([before.ring, after.ring]).toEqual([s.ring, s.ring]);
      expect(withNeighbours(after)[1]).toBe(s);
    }
    expect(withNeighbours(SECTIONS[0]).map((s) => s.idx)).toEqual([0, TIERS[0].sections - 1, 1]);
  });

  test("sharing out loses no seat", () => {
    expect(shareOut(10, [1, 1, 1])).toEqual([4, 3, 3]);
  });
});
