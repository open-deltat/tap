import { describe, expect, test } from "bun:test";
import { geoGrid, kmBetween, type LatLon } from "../geo-grid";

/** Repeatable "random" numbers in [0, 1), so a failure can be run again. */
function numbers(seed: number): () => number {
  const state = { n: seed };
  return () => {
    state.n = (state.n * 48_271) % 2_147_483_647;
    return state.n / 2_147_483_647;
  };
}

const scan = <T extends LatLon>(items: readonly T[], center: LatLon, km: number) =>
  items.filter((p) => kmBetween(center, p) <= km);

describe("distance", () => {
  test("matches known distances, across the date line and over a pole too", () => {
    const paris = { lat: 48.8566, lon: 2.3522 };
    expect(kmBetween({ lat: 51.5074, lon: -0.1278 }, paris)).toBeCloseTo(343.6, 0);
    expect(kmBetween(paris, paris)).toBe(0);
    expect(kmBetween({ lat: 0, lon: 179.9 }, { lat: 0, lon: -179.9 })).toBeCloseTo(22.24, 1);
    expect(kmBetween({ lat: 89.9, lon: 0 }, { lat: 89.9, lon: 180 })).toBeCloseTo(22.24, 1);
    // Opposite ends of the earth, where rounding could push the arcsine out of range.
    expect(kmBetween({ lat: 0, lon: 0 }, { lat: 0, lon: 180 })).toBeCloseTo(20_015, 0);
  });
});

describe("finding what is near", () => {
  const random = numbers(20_261_230);
  const anywhere = Array.from({ length: 2_000 }, (_, id) => ({ id, lat: random() * 180 - 90, lon: random() * 360 - 180 }));
  const around = (lat: number, lon: number, spread: number, n: number, from: number) =>
    Array.from({ length: n }, (_, i) => ({
      id: from + i,
      lat: Math.max(-90, Math.min(90, lat + (random() - 0.5) * spread)),
      lon: ((lon + (random() - 0.5) * spread + 540) % 360) - 180,
    }));
  const items = [
    ...anywhere,
    ...around(50.94, 6.96, 3, 1_000, 10_000), // a city and its surroundings
    ...around(-17, 180, 3, 1_000, 20_000), // both sides of the date line
    ...around(90, 0, 2, 500, 30_000), // the north pole, but only a few longitudes
    ...Array.from({ length: 500 }, (_, i) => ({ id: 40_000 + i, lat: -90 + random() * 1.5, lon: random() * 360 - 180 })),
    ...[-180, 180].map((lon, i) => ({ id: 50_000 + i, lat: 0, lon })),
    ...[-90, 90].map((lat, i) => ({ id: 50_010 + i, lat, lon: 0 })),
  ];
  const grid = geoGrid(items);
  const centers = [
    { lat: 50.94, lon: 6.96 },
    { lat: -17, lon: 179.99 },
    { lat: -17, lon: -179.99 },
    { lat: 0, lon: 180 },
    { lat: 0, lon: -180 },
    { lat: 90, lon: 0 },
    { lat: -90, lon: 77 },
    { lat: 89.5, lon: -120 },
    { lat: -89.2, lon: 179 },
    ...Array.from({ length: 200 }, () => ({ lat: random() * 180 - 90, lon: random() * 360 - 180 })),
    ...Array.from({ length: 200 }, () => ({ lat: 50.94 + random() - 0.5, lon: 6.96 + random() - 0.5 })),
  ];

  test.each([0.1, 1, 5, 11.1, 11.2, 25, 44.5, 100])("gives what measuring every distance gives, within %p km", (km) => {
    for (const center of centers) {
      const near = grid.near(center, km);
      expect(near.map((f) => f.item.id).sort()).toEqual(scan(items, center, km).map((p) => p.id).sort());
      expect(near.map((f) => f.km)).toEqual(near.map((f) => f.km).sort((a, b) => a - b));
    }
  });

  test("-180 and 180 are the same place", () => {
    expect(grid.near({ lat: 0, lon: 180 }, 0.1).map((f) => f.item.id).sort()).toEqual([50_000, 50_001]);
    expect(grid.near({ lat: 0, lon: -180 }, 0.1).map((f) => f.item.id).sort()).toEqual([50_000, 50_001]);
  });

  test("an empty map finds nothing", () => {
    expect(geoGrid([]).near({ lat: 0, lon: 0 }, 100)).toEqual([]);
  });
});
