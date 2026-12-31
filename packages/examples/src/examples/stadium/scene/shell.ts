import shell from "../arena-shell.json";
import { OUTER_DEPTH } from "../bowl";

// The building's outside as one cross section: a façade that stands out like a cushion, and the roof
// that goes on from its top to just above the edge of the pitch.

export interface ShellPoint {
  depth: number;
  y: number;
}

/** From the opening over the pitch out to the eaves. */
export const ROOF: readonly ShellPoint[] = shell.roof.map(([depth, y]) => ({ depth, y }));
export const OPENING = ROOF[0];
export const EAVES = ROOF[ROOF.length - 1];

export function roofAt(depth: number): ShellPoint {
  const i = Math.max(1, ROOF.findIndex((p) => p.depth >= depth));
  const [a, b] = [ROOF[i - 1], ROOF[i]];
  return { depth, y: a.y + ((b.y - a.y) * (depth - a.depth)) / (b.depth - a.depth) };
}

/** `up` from 0 at the ground to 1 at the eaves, fullest at two thirds. */
export function facadeAt(up: number): ShellPoint {
  const foot = OUTER_DEPTH + 1;
  return { depth: foot + (EAVES.depth - foot) * up + 2.6 * Math.sin(up * Math.PI) * (0.6 + 0.4 * up), y: EAVES.y * up };
}
