// The stadium's plan: a closed, bowed curve around the pitch, built from circle arcs. Every row of
// seats is the same curve moved outward, and moving a circle arc outward gives a circle arc, so
// lengths along a row and the way back from a point to its row are exact, not approximated.
//
// `theta` is the direction the curve faces at a point (its outward normal, in the x/z plane) and
// `depth` how far outside the inner edge the point lies, in metres.

/** Half length and half width of the bowl's inner edge. The pitch is 105 by 68 m. */
const HALF_LENGTH = 70;
const HALF_WIDTH = 49;
/** Where the end arc hands over to the corner arc, and the corner arc to the side arc. */
const END_TO_CORNER = 0.26;
const CORNER_TO_SIDE = Math.PI / 2 - 0.3;
const CORNER_RADIUS = 28;

const TAU = Math.PI * 2;
/** Rows and sections are counted from the middle of the north side. */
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

/** Nine arcs (the north side counts twice, being cut at the start), sorted by theta, covering -PI/2 to 3PI/2 without a gap. */
function buildArcs(): Arc[] {
  const { end, side } = solveRadii();
  const ex = HALF_LENGTH - end;
  const sz = HALF_WIDTH - side;
  const kx = ex + (end - CORNER_RADIUS) * Math.cos(END_TO_CORNER);
  const kz = (end - CORNER_RADIUS) * Math.sin(END_TO_CORNER);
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

/** Any angle, brought into one turn from START. */
export function wrapTheta(theta: number): number {
  const t = (theta - START) % TAU;
  return START + (t < 0 ? t + TAU : t);
}

export function pointAt(theta: number, depth: number): PlanPoint {
  const t = wrapTheta(theta);
  const arc = ARCS.find((a) => t <= a.to) ?? ARCS[ARCS.length - 1];
  const r = arc.radius + depth;
  return { x: arc.cx + r * Math.cos(t), z: arc.cz + r * Math.sin(t) };
}

/** Length of the row at `depth` between two directions, going round from `from` to `to`. */
export function rowLength(from: number, to: number, depth: number): number {
  return ARCS.reduce((sum, a) => {
    const overlap = Math.min(to, a.to) - Math.max(from, a.from);
    return overlap > 0 ? sum + overlap * (a.radius + depth) : sum;
  }, 0);
}

/** One full turn, from START to where it began. */
export const END = START + TAU;

/** The direction reached after walking `length` along the row at `depth`, from `from` on. */
export function walk(from: number, length: number, depth: number): number {
  let left = length;
  for (const a of ARCS) {
    if (a.to <= from) continue;
    const start = Math.max(from, a.from);
    const available = (a.to - start) * (a.radius + depth);
    if (left <= available) return start + left / (a.radius + depth);
    left -= available;
  }
  return END;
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
