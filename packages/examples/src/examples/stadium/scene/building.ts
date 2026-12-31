import type { BufferGeometry } from "three";
import { BOX_HEIGHT, OUTER_DEPTH, PROFILE, SECTIONS, type Section, type TierProfile } from "../bowl";
import { END, pointAt, rowLength, START, walk } from "../oval";
import type { Vec3 } from "../pick";
import type { Matter } from "./palette";
import { createFaces, type Faces } from "./solids";

// Everything that is built: steps, walls, the outer skin, the glass boxes, the goals and the roof.

const AROUND = 168;
const RIBS = 64;
const FINS = 232;
const ROOF = { inner: 25, outer: OUTER_DEPTH + 4, innerHeight: 46.5, outerHeight: 45 } as const;

/** Directions that cut the way round, halfway up the stands, into equal lengths. */
function directions(count: number): number[] {
  const depth = 34;
  const total = rowLength(START, END, depth);
  return Array.from({ length: count + 1 }, (_, i) => (i === count ? END : walk(START, (i * total) / count, depth)));
}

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
  const half = 0.01;
  for (const s of SECTIONS.filter((x) => x.ring === ring))
    f.quad(at(s.from - half, depth, bottom), at(s.from + half, depth, bottom), at(s.from + half, depth, bottom + 2), at(s.from - half, depth, bottom + 2), "door");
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

/** How far the outer skin stands out at a height: narrow at the ground, fullest at two thirds. */
const bulge = (y: number) => 1.2 + 5.2 * Math.sin(Math.min(1, y / 46) * 2.1);

function skin(f: Faces, round: readonly number[]) {
  wall(f, round, OUTER_DEPTH, 0, 43, "wall");
  for (const floor of [1, 9.6, 18.2, 26.8, 35.4]) wall(f, round, OUTER_DEPTH + 0.15, floor, floor + 5.2, "window");
  const cuts = [0.5, 11, 22, 33, 44];
  const half = 0.0013;
  const thick = 2.2;
  for (const theta of directions(FINS).slice(0, -1))
    for (let i = 0; i < cuts.length - 1; i++) {
      const [y0, y1] = [cuts[i], cuts[i + 1]];
      const [d0, d1] = [OUTER_DEPTH + bulge(y0), OUTER_DEPTH + bulge(y1)];
      const [left, right] = [theta - half, theta + half];
      for (const side of [left, right]) f.quad(at(side, d0 - thick, y0), at(side, d0, y0), at(side, d1, y1), at(side, d1 - thick, y1), "steel");
      f.quad(at(left, d0, y0), at(right, d0, y0), at(right, d1, y1), at(left, d1, y1), "steel");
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
  const round = directions(AROUND);
  steps(f, round);
  walls(f, round);
  skin(f, round);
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

/** Ribs and rings; the skin between them is glass and drawn apart. */
export function roofFrameGeometry(): BufferGeometry {
  const f = createFaces();
  const round = directions(AROUND);
  for (const theta of directions(RIBS).slice(0, -1)) f.beam(at(theta, ROOF.outer, ROOF.outerHeight - 0.9), at(theta, ROOF.inner, ROOF.innerHeight - 0.3), 0.11, 1.3, "steel", 0.3);
  const rings = [
    { depth: ROOF.inner, y: ROOF.innerHeight, across: 0.35, deep: 0.8 },
    { depth: ROOF.outer, y: ROOF.outerHeight, across: 0.6, deep: 0.7 },
    { depth: 46, y: 45.9, across: 0.14, deep: 0.2 },
  ];
  for (const r of rings) for (let i = 0; i < round.length - 1; i++) f.beam(at(round[i], r.depth, r.y), at(round[i + 1], r.depth, r.y), r.across, r.deep, "steel");
  return f.build();
}

export function roofSkinGeometry(): BufferGeometry {
  const f = createFaces();
  const round = directions(AROUND);
  const [inner, outer] = [ROOF.innerHeight + 0.6, ROOF.outerHeight + 0.6];
  for (let i = 0; i < round.length - 1; i++)
    f.quad(at(round[i], ROOF.inner, inner), at(round[i + 1], ROOF.inner, inner), at(round[i + 1], ROOF.outer, outer), at(round[i], ROOF.outer, outer), "steel");
  return f.build();
}

/** The floodlights, on the inside of the roof's inner edge, one at the end of every rib. */
export function lampPlaces(): Vec3[] {
  return directions(RIBS)
    .slice(0, -1)
    .map((theta) => at(theta, ROOF.inner - 0.8, ROOF.innerHeight - 0.2));
}
