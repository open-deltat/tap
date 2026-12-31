import type { BufferGeometry } from "three";
import { BOX_HEIGHT, OUTER_DEPTH, PROFILE, SECTIONS, type Section, type TierProfile } from "../bowl";
import { evenly, pointAt, walk } from "../oval";
import type { Vec3 } from "../pick";
import type { Matter } from "./palette";
import { EAVES, facadeAt, OPENING, ROOF, roofAt, type ShellPoint } from "./shell";
import { createFaces, type Faces } from "./solids";

// Everything that is built: steps, walls, the outer skin, the glass boxes, the goals and the roof.

/** The way round, cut into equal lengths halfway up the stands. */
const ROUND = evenly(168, 34);
const LAMPS = evenly(64, 34).slice(0, -1);

const at = (theta: number, depth: number, y: number): Vec3 => ({ ...pointAt(theta, depth), y });

function level(f: Faces, round: readonly number[], from: number, to: number, y: number, matter: Matter) {
  for (let i = 0; i < round.length - 1; i++) f.quad(at(round[i], from, y), at(round[i + 1], from, y), at(round[i + 1], to, y), at(round[i], to, y), matter);
}

function wall(f: Faces, round: readonly number[], depth: number, bottom: number, top: number, matter: Matter) {
  for (let i = 0; i < round.length - 1; i++) f.quad(at(round[i], depth, bottom), at(round[i + 1], depth, bottom), at(round[i + 1], depth, top), at(round[i], depth, top), matter);
}

function steps(f: Faces, round: readonly number[]) {
  for (const p of PROFILE.slice(0, 3))
    for (let row = 0; row < p.rows; row++) {
      const [front, y] = [p.depth + row * p.tread, p.height + row * p.rise];
      level(f, round, front, front + p.tread, y, "step");
      wall(f, round, front + p.tread, y, y + p.rise, "step");
    }
}

/** The way in: a dark opening at the foot of every aisle. */
function doors(f: Faces, ring: number, depth: number, bottom: number) {
  for (const s of SECTIONS.filter((x) => x.ring === ring)) {
    const [left, right] = [walk(s.from, -0.8, depth), walk(s.from, 0.8, depth)];
    f.quad(at(left, depth, bottom), at(right, depth, bottom), at(right, depth, bottom + 2), at(left, depth, bottom + 2), "door");
  }
}

function walls(f: Faces, round: readonly number[]) {
  const [lower, club, upper, box] = PROFILE;
  const top = (p: TierProfile) => p.height + p.rows * p.rise;
  const end = (p: TierProfile) => p.depth + p.rows * p.tread;

  wall(f, round, -0.05, 0, lower.height - 0.4, "wall");
  const ledge = lower.height + 0.12;
  wall(f, round, -0.05, lower.height - 0.4, ledge, "ribbon");
  level(f, round, -0.05, 0.2, ledge, "steel");
  wall(f, round, 0.2, lower.height, ledge, "steel");
  level(f, round, end(lower), club.depth, top(lower), "step");
  wall(f, round, club.depth - 0.02, top(lower), club.height + 0.35, "wall");
  doors(f, 0, club.depth - 0.1, top(lower));
  wall(f, round, club.depth - 0.2, club.height, club.height + 0.35, "ribbon");
  level(f, round, end(club), box.depth, top(club), "step");
  wall(f, round, box.depth + 0.5, top(club), box.height + BOX_HEIGHT, "glass");
  level(f, round, box.depth - 0.7, upper.depth, box.height + BOX_HEIGHT, "wall");
  wall(f, round, box.depth - 0.7, box.height + BOX_HEIGHT - 0.35, box.height + BOX_HEIGHT, "steel");
  wall(f, round, upper.depth - 0.2, box.height + BOX_HEIGHT, upper.height, "wall");
  wall(f, round, upper.depth - 0.2, upper.height, upper.height + 0.4, "ribbon");
  level(f, round, end(upper), OUTER_DEPTH, top(upper), "step");
}

const on = (theta: number, { depth, y }: ShellPoint): Vec3 => at(theta, depth, y);

/** Cushions beside each other on the façade; the lines on the roof go on from every second one. */
const CUSHIONS = 88;
/** Directions of the lattice's crossings: every other row of them stands half a cushion further on. */
const crossings = evenly(CUSHIONS * 2, OUTER_DEPTH);
const crossing = (i: number) => crossings[((i % (CUSHIONS * 2)) + CUSHIONS * 2) % (CUSHIONS * 2)];
const FACADE_ROWS = 9;

/** The façade: diamonds of air-filled foil, each standing out a little in its middle. */
function skin(f: Faces) {
  wall(f, ROUND, OUTER_DEPTH, 0, EAVES.y, "wall");
  wall(f, ROUND, OUTER_DEPTH + 0.15, 0.6, 5.4, "window");
  const row = (k: number) => facadeAt(0.03 + (0.97 * k) / FACADE_ROWS);
  // The lowest and the highest row are half diamonds, cut off by the ground and by the roof.
  for (let k = 0; k <= FACADE_ROWS; k++)
    for (let i = k % 2; i < CUSHIONS * 2; i += 2) {
      const [left, right] = [on(crossing(i - 1), row(k)), on(crossing(i + 1), row(k))];
      const bottom = on(crossing(i), row(Math.max(k - 1, 0)));
      const top = on(crossing(i), row(Math.min(k + 1, FACADE_ROWS)));
      const swell = { ...row(k), depth: row(k).depth + 0.55 };
      const middle = on(crossing(i), k === 0 ? row(0.35) : k < FACADE_ROWS ? swell : row(k - 0.35));
      const seam = 0.06;
      const inset = (p: Vec3): Vec3 => ({ x: p.x + (middle.x - p.x) * seam, y: p.y + (middle.y - p.y) * seam, z: p.z + (middle.z - p.z) * seam });
      const corners = [bottom, right, top, left].map(inset);
      corners.forEach((c, n) => f.quad(c, corners[(n + 1) % 4], middle, middle, "cushion"));
    }
  // Behind the seams.
  for (let k = 0; k < FACADE_ROWS; k++)
    for (let i = 0; i < ROUND.length - 1; i++) {
      const [low, high] = [row(k), row(k + 1)].map((p) => ({ ...p, depth: p.depth - 0.35 }));
      f.quad(on(ROUND[i], low), on(ROUND[i + 1], low), on(ROUND[i + 1], high), on(ROUND[i], high), "wall");
    }
}

/** One side of the pitch: posts, bar, and the frame that holds the net. */
function goal(f: Faces, side: 1 | -1) {
  const [x, back, half, high] = [52.5 * side, 54.4 * side, 3.72, 2.5];
  const p = (px: number, y: number, z: number): Vec3 => ({ x: px, y, z });
  for (const z of [-half, half]) {
    f.beam(p(x, 0, z), p(x, high, z), 0.07, 0.07, "steel");
    f.beam(p(x, high, z), p(back, 0, z), 0.03, 0.03, "steel");
    f.beam(p(x, 0.03, z), p(back, 0.03, z), 0.03, 0.03, "steel");
  }
  f.beam(p(x, high, -half), p(x, high, half), 0.07, 0.07, "steel");
  f.beam(p(back, 0.03, -half), p(back, 0.03, half), 0.03, 0.03, "steel");
}

export function buildingGeometry(): BufferGeometry {
  const f = createFaces();
  steps(f, ROUND);
  walls(f, ROUND);
  skin(f);
  goal(f, 1);
  goal(f, -1);
  return f.build();
}

/** A box's glass front in its frame. Lit while it is free, dark once somebody has it. */
export function boxGeometry(section: Section, taken: boolean): BufferGeometry {
  const f = createFaces();
  const p = PROFILE[section.ring];
  const [bottom, top] = [p.height - 0.1, p.height + BOX_HEIGHT - 0.4];
  const panes = 6;
  const cut = (i: number) => section.from + ((section.to - section.from) * i) / panes;
  const front = p.depth - 0.5;
  for (let i = 0; i <= panes; i++) f.beam(at(cut(i), front - 0.08, bottom), at(cut(i), front - 0.08, top), 0.05, 0.05, "steel");
  for (let i = 0; i < panes; i++) {
    f.quad(at(cut(i), front, bottom), at(cut(i + 1), front, bottom), at(cut(i + 1), front, top), at(cut(i), front, top), taken ? "boxTaken" : "box");
    for (const y of [bottom, top]) f.beam(at(cut(i), front - 0.1, y), at(cut(i + 1), front - 0.1, y), 0.12, 0.12, "steel");
  }
  return f.build();
}

/** The façade's diamonds, twice as wide, going on over the roof; the foil between them is drawn apart. */
export function roofFrameGeometry(): BufferGeometry {
  const f = createFaces();
  const rows = 6;
  const row = (k: number) => roofAt(EAVES.depth + ((OPENING.depth - EAVES.depth) * k) / rows);
  for (let k = 0; k < rows; k++)
    for (let i = (k % 2) * 2; i < CUSHIONS * 2; i += 4)
      for (const side of [-2, 2]) f.beam(on(crossing(i), row(k)), on(crossing(i + side), row(k + 1)), 0.1, 0.16, "steel");
  for (const { point, across, deep } of [
    { point: OPENING, across: 0.35, deep: 0.8 },
    { point: EAVES, across: 0.4, deep: 0.4 },
  ])
    for (let i = 0; i < ROUND.length - 1; i++) f.beam(on(ROUND[i], point), on(ROUND[i + 1], point), across, deep, "steel");
  return f.build();
}

export function roofSkinGeometry(): BufferGeometry {
  const f = createFaces();
  for (let k = 0; k < ROOF.length - 1; k++)
    for (let i = 0; i < ROUND.length - 1; i++) f.quad(on(ROUND[i], ROOF[k]), on(ROUND[i + 1], ROOF[k]), on(ROUND[i + 1], ROOF[k + 1]), on(ROUND[i], ROOF[k + 1]), "steel");
  return f.build();
}

/** The floodlights, on the inside of the roof's inner edge. */
export function lampPlaces(): Vec3[] {
  return LAMPS.map((theta) => at(theta, OPENING.depth - 0.8, OPENING.y - 0.2));
}
