// The stadium's plan: a closed curve around the pitch, built from circle arcs: long, almost straight
// sides and tight corners. Every row of seats is the same curve moved outward, and moving a circle
// arc outward gives a circle arc, so lengths along a row and the way back from a point to its row are
// exact, not approximated.
//
// `theta` is the direction the curve faces at a point (its outward normal, in the x/z plane) and
// `depth` how far outside the inner edge the point lies, in metres. Along a side theta hardly changes,
// so whatever is measured along a row is measured in metres.

/**
 * Half length and half width of the bowl's inner edge; the pitch is 105 by 68 m. These five numbers
 * are the ones with which the curve runs closest to the outlines behind arena-blocks.json.
 */
const HALF_LENGTH = 61.4;
const HALF_WIDTH = 42.7;
/** Where the end arc hands over to the corner arc, and the corner arc to the side arc. */
const END_TO_CORNER = 0.043;
const CORNER_TO_SIDE = 1.5545;
const CORNER_RADIUS = 7.6;

const TAU = Math.PI * 2;
/** Lengths along a row are counted from the middle of the north side. */
export const START = -Math.PI / 2;

interface Arc {
  from: number;
  to: number;
  radius: number;
  cx: number;
  cz: number;
}

export interface PlanPoint {
  x: number;
  z: number;
}

/** The radii of the end and side arcs that make the quarter meet both axes at a right angle. */
function solveRadii(): { end: number; side: number } {
  const [ca, sa] = [Math.cos(END_TO_CORNER), Math.sin(END_TO_CORNER)];
  const [cb, sb] = [Math.cos(CORNER_TO_SIDE), Math.sin(CORNER_TO_SIDE)];
  const x = HALF_LENGTH - CORNER_RADIUS * (ca - cb);
  const z = HALF_WIDTH - CORNER_RADIUS * (sb - sa);
  const det = (1 - ca) * (1 - sb) - cb * sa;
  return { end: (x * (1 - sb) - cb * z) / det, side: ((1 - ca) * z - sa * x) / det };
}

const RADII = solveRadii();

/** The circle that rounds a corner, in the quarter where x and z are positive. */
export const CORNER = {
  x: HALF_LENGTH - RADII.end + (RADII.end - CORNER_RADIUS) * Math.cos(END_TO_CORNER),
  z: (RADII.end - CORNER_RADIUS) * Math.sin(END_TO_CORNER),
  radius: CORNER_RADIUS,
} as const;

/** Nine arcs (the north side counts twice, being cut at the start), sorted by theta, covering -PI/2 to 3PI/2 without a gap. */
function buildArcs(): Arc[] {
  const { end, side } = RADII;
  const ex = HALF_LENGTH - end;
  const sz = HALF_WIDTH - side;
  const { x: kx, z: kz } = CORNER;
  const a = END_TO_CORNER;
  const b = CORNER_TO_SIDE;
  return [
    { from: -Math.PI / 2, to: -b, radius: side, cx: 0, cz: -sz },
    { from: -b, to: -a, radius: CORNER_RADIUS, cx: kx, cz: -kz },
    { from: -a, to: a, radius: end, cx: ex, cz: 0 },
    { from: a, to: b, radius: CORNER_RADIUS, cx: kx, cz: kz },
    { from: b, to: Math.PI - b, radius: side, cx: 0, cz: sz },
    { from: Math.PI - b, to: Math.PI - a, radius: CORNER_RADIUS, cx: -kx, cz: kz },
    { from: Math.PI - a, to: Math.PI + a, radius: end, cx: -ex, cz: 0 },
    { from: Math.PI + a, to: Math.PI + b, radius: CORNER_RADIUS, cx: -kx, cz: -kz },
    { from: Math.PI + b, to: (3 * Math.PI) / 2, radius: side, cx: 0, cz: -sz },
  ];
}

const ARCS = buildArcs();

/** Any angle, brought into the turn that begins at `from`. */
export function wrapTheta(theta: number, from = START): number {
  const t = (theta - from) % TAU;
  return from + (t < 0 ? t + TAU : t);
}

export function pointAt(theta: number, depth: number): PlanPoint {
  const t = wrapTheta(theta);
  const arc = ARCS.find((a) => t <= a.to) ?? ARCS[ARCS.length - 1];
  const r = arc.radius + depth;
  return { x: arc.cx + r * Math.cos(t), z: arc.cz + r * Math.sin(t) };
}

/** One full turn, from START to where it began. */
export const END = START + TAU;

const around = (depth: number) => ARCS.reduce((sum, a) => sum + (a.to - a.from) * (a.radius + depth), 0);

/** Metres from START to a direction, on in the next turn and back in the one before. */
function metresTo(theta: number, depth: number): number {
  const turns = Math.floor((theta - START) / TAU);
  const t = theta - turns * TAU;
  const within = ARCS.reduce((sum, a) => sum + Math.max(0, Math.min(t, a.to) - a.from) * (a.radius + depth), 0);
  return turns * around(depth) + within;
}

/** Length of the row at `depth` between two directions, going round from `from` to `to`. */
export function rowLength(from: number, to: number, depth: number): number {
  return metresTo(to, depth) - metresTo(from, depth);
}

/** The direction reached after walking `length` along the row at `depth`, from `from` on; backwards below 0. */
export function walk(from: number, length: number, depth: number): number {
  const total = around(depth);
  const metres = metresTo(from, depth) + length;
  const turns = Math.floor(metres / total);
  let left = metres - turns * total;
  for (const a of ARCS) {
    const available = (a.to - a.from) * (a.radius + depth);
    if (left <= available) return a.from + left / (a.radius + depth) + turns * TAU;
    left -= available;
  }
  return END + turns * TAU;
}

/** Directions that cut the row at `depth` into `count` equal lengths, the first one again at the end. */
export function evenly(count: number, depth: number): number[] {
  return Array.from({ length: count + 1 }, (_, i) => (i === count ? END : walk(START, (i * around(depth)) / count, depth)));
}

/** Which direction and depth a point on the ground belongs to. Depth is negative on the pitch. */
export function locate(x: number, z: number): { theta: number; depth: number } {
  let best = { theta: 0, depth: -Infinity };
  for (const a of ARCS) {
    const theta = wrapTheta(Math.atan2(z - a.cz, x - a.cx));
    const inside = theta >= a.from - 1e-9 && theta <= a.to + 1e-9;
    if (!inside) continue;
    const depth = Math.hypot(x - a.cx, z - a.cz) - a.radius;
    // Deep inside the bowl several arcs can claim a point; the nearest edge is the one that counts.
    if (depth > best.depth) best = { theta, depth };
  }
  return best;
}
