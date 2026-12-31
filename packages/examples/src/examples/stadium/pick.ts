// What a tap or the pointer means: the first place where a line of sight meets the stands.

import { cellUnder, OUTER_DEPTH, PROFILE, sectionUnder, surfaceHeight, type Section } from "./bowl";
import { locate, pointAt } from "./oval";

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface StandHit {
  section: Section;
  cell: number | null;
  point: Vec3;
  theta: number;
  depth: number;
}

/** People tap the seat they see, and a seat stands above its step. */
const SEAT_HEIGHT = 0.45;
const STEP = 0.35;
const TOP = surfaceHeight(OUTER_DEPTH - 0.1) + SEAT_HEIGHT;
const REACH = pointAt(0, OUTER_DEPTH).x + 1;

function above(origin: Vec3, dir: Vec3, t: number): number {
  const { depth } = locate(origin.x + dir.x * t, origin.z + dir.z * t);
  return origin.y + dir.y * t - surfaceHeight(depth) - (depth >= 0 && depth < OUTER_DEPTH ? SEAT_HEIGHT : 0);
}

/** `dir` has length 1. Null where the line meets the pitch, the ground outside, or nothing. */
export function pickStand(origin: Vec3, dir: Vec3): StandHit | null {
  if (dir.y >= 0 && origin.y > TOP) return null;
  const start = origin.y > TOP ? (TOP - origin.y) / dir.y : Math.max(0, Math.hypot(origin.x, origin.z) - REACH);
  const far = start + 4 * REACH;
  for (let t = start; t < far; t += STEP) {
    if (above(origin, dir, t) > 0) continue;
    let [out, inside] = [Math.max(0, t - STEP), t];
    for (let i = 0; i < 12; i++) {
      const mid = (out + inside) / 2;
      if (above(origin, dir, mid) > 0) out = mid;
      else inside = mid;
    }
    const point = { x: origin.x + dir.x * inside, y: origin.y + dir.y * inside, z: origin.z + dir.z * inside };
    const { theta, depth } = locate(point.x, point.z);
    if (depth < PROFILE[0].depth - 0.6) return null;
    const section = sectionUnder(theta, depth);
    return section && { section, cell: cellUnder(section, theta, depth), point, theta, depth };
  }
  return null;
}
