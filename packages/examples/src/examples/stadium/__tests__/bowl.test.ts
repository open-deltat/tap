import { describe, expect, test } from "bun:test";
import { BOX_RING, cellUnder, PROFILE, rowOf, SEAT_TOTAL, seatPlace, SECTIONS, sectionPlaces, sectionUnder, shareOut, surfaceHeight, withNeighbours } from "../bowl";
import { END, locate, pointAt, rowLength, START, walk } from "../oval";
import { TIERS } from "../structure";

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
      const [a, b] = [pointAt(theta, 0), pointAt(theta + 1e-6, 0)];
      expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeLessThan(1e-3);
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
    expect(SECTIONS).toHaveLength(92);
    expect(SEAT_TOTAL).toBe(TIERS.reduce((n, t) => n + t.sections * t.capacity, 0));
    for (const s of SECTIONS) expect(s.rowCounts.reduce((a, b) => a + b, 0)).toBe(s.capacity);
  });

  test("seats are a seat's width apart, in every section", () => {
    for (const s of SECTIONS.filter((x) => !x.isBox))
      for (const p of sectionPlaces(s)) {
        expect(p.width).toBeGreaterThan(0.4);
        expect(p.width).toBeLessThan(0.62);
      }
  });

  test("sections of a tier stand side by side without overlapping", () => {
    for (const ring of [0, 1, 2]) {
      const tier = SECTIONS.filter((s) => s.ring === ring);
      tier.slice(1).forEach((s, i) => expect(s.from).toBeCloseTo(tier[i].to, 9));
      expect(tier[0].from).toBe(START);
      expect(tier[tier.length - 1].to).toBe(END);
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
