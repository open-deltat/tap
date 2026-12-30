// Finding what is near a point without measuring the distance to everything.
//
// The map is cut into squares, at three sizes. A question uses the smallest squares that are at
// least as tall as its range, so it opens a handful whether it asks for 1 km or 100. The squares
// only narrow down what to measure; the distance on the sphere decides.

export interface LatLon {
  readonly lat: number;
  readonly lon: number;
}

export interface Near<T> {
  readonly item: T;
  readonly km: number;
}

const EARTH_KM = 6371.0088;
const RAD = Math.PI / 180;
/** Sides in degrees: about 11, 44 and 178 km from south to north. Each divides 360, so columns wrap cleanly. */
const SIZES = [0.1, 0.4, 1.6] as const;
/** About 10 cm, so that rounding never puts a point on the wrong side of a square's edge. */
const MARGIN = 1e-6;

export function kmBetween(a: LatLon, b: LatLon): number {
  const h =
    Math.sin(((b.lat - a.lat) * RAD) / 2) ** 2 +
    Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(((b.lon - a.lon) * RAD) / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

const columnsOf = (size: number) => Math.round(360 / size);
const rowAt = (lat: number, size: number) => Math.floor((lat + 90) / size);
const columnAt = (lon: number, size: number) => Math.floor((lon + 180) / size);
/** The same square seen from either side of the date line. */
const wrap = (column: number, columns: number) => ((column % columns) + columns) % columns;
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

/** The squares a circle can touch. A circle that reaches a pole touches every longitude. */
function squaresWithin(center: LatLon, km: number, size: number): string[] {
  const angle = km / EARTH_KM;
  const dLat = angle / RAD + MARGIN;
  const rows = range(rowAt(center.lat - dLat, size), rowAt(center.lat + dLat, size));
  const columns = columnsOf(size);
  const reachesPole = Math.abs(center.lat) + dLat >= 90;
  const dLon = reachesPole ? 180 : Math.asin(Math.min(1, Math.sin(angle) / Math.cos(center.lat * RAD))) / RAD + MARGIN;
  const first = columnAt(center.lon - dLon, size);
  const last = Math.min(columnAt(center.lon + dLon, size), first + columns - 1);
  return rows.flatMap((row) => range(first, last).map((column) => `${row}:${wrap(column, columns)}`));
}

export function geoGrid<T extends LatLon>(items: readonly T[]): { near(center: LatLon, km: number): Near<T>[] } {
  const levels = SIZES.map((size) => ({
    size,
    squares: Map.groupBy(items, (p) => `${rowAt(p.lat, size)}:${wrap(columnAt(p.lon, size), columnsOf(size))}`),
  }));
  const coarsest = levels[levels.length - 1];
  return {
    /** Everything within `km`, nearest first. */
    near(center, km) {
      const level = levels.find((l) => l.size >= km / EARTH_KM / RAD) ?? coarsest;
      if (!level) return [];
      return squaresWithin(center, km, level.size)
        .flatMap((square) => level.squares.get(square) ?? [])
        .map((item) => ({ item, km: kmBetween(center, item) }))
        .filter((found) => found.km <= km)
        .sort((a, b) => a.km - b.km);
    },
  };
}
