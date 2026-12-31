// The stands: how each tier rises, where its sections begin and end, and where every single seat
// stands. Pure numbers in metres (y is up), so drawing, tapping and seat names share one source.

import blocks from "./arena-blocks.json";
import { pointAt, rowLength, walk, wrapTheta } from "./oval";
import { TIERS } from "./structure";

/** The premium boxes' ring: one glass room each, between the two upper stands. */
export const BOX_RING = 3;
const AISLE = 1;
/** How far back on its step a seat stands. */
const SEAT_ON_STEP = 0.6;

export interface TierProfile {
  /** Distance of the first row's front edge from the bowl's inner edge, and its height. */
  depth: number;
  height: number;
  rows: number;
  tread: number;
  rise: number;
}

/**
 * Indexed by ring. Rows of the box ring are not steps: it is a storey of glass rooms. Where each tier
 * begins is the map's, to the metre; the rows are as many as the published seats need, at the
 * published 24, 30 and 34 degrees.
 */
export const PROFILE: readonly TierProfile[] = [
  { depth: 0, height: 1, rows: 25, tread: 0.78, rise: 0.35 },
  { depth: 19.7, height: 10.5, rows: 23, tread: 0.8, rise: 0.46 },
  { depth: 42.2, height: 25.5, rows: 18, tread: 0.8, rise: 0.54 },
  { depth: 38.7, height: 21.3, rows: 1, tread: 3.2, rise: 0 },
];

export const BOX_HEIGHT = 3.5;
/** Where the wall behind the walkway at the top stands. */
export const OUTER_DEPTH = 64;

/** Some rows of a section, and the directions between which they run. */
interface Part {
  first: number;
  last: number;
  from: number;
  to: number;
}

export interface Section {
  /** Position in the whole stadium's list of sections. */
  index: number;
  ring: number;
  idx: number;
  capacity: number;
  isBox: boolean;
  from: number;
  to: number;
  /** In a corner the front of a block can be cut differently from its back, or belong to another block. */
  parts: readonly Part[];
  /** Seats in each row of the tier, front to back: none in rows that aren't this block's. A box has one row of one. */
  rowCounts: readonly number[];
  /** Number of the section's first seat in the whole stadium's list of seats. */
  firstSeat: number;
}

export interface SeatPlace {
  x: number;
  y: number;
  z: number;
  theta: number;
  /** Space the seat has along its row. */
  width: number;
}

/** Splits `total` seats over rows in proportion to their length, to the last seat. */
export function shareOut(total: number, weights: readonly number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  const exact = weights.map((w) => (total * w) / sum);
  const counts = exact.map(Math.floor);
  const missing = total - counts.reduce((a, b) => a + b, 0);
  const byRest = exact.map((e, i) => ({ i, rest: e - Math.floor(e) })).sort((a, b) => b.rest - a.rest || a.i - b.i);
  for (const { i } of byRest.slice(0, missing)) counts[i] += 1;
  return counts;
}

const BOX_WIDTH = 13;
const BOX_GAP = 1.4;

/** Half the boxes on each long side, gathered around the halfway line. */
function boxPart(idx: number, count: number): Part {
  const perSide = count / 2;
  const side = idx < perSide ? Math.PI * 1.5 : Math.PI / 2;
  const centre = ((idx % perSide) - (perSide - 1) / 2) * (BOX_WIDTH + BOX_GAP);
  const at = (offset: number) => walk(side, centre + offset, PROFILE[BOX_RING].depth);
  return { first: 0, last: 0, from: at(-BOX_WIDTH / 2), to: at(BOX_WIDTH / 2) };
}

const partOf = (parts: readonly Part[], row: number) => parts.find((p) => row >= p.first && row <= p.last) ?? null;

/** Metres of seats in a row of a block, without its aisle. */
function seatLength(ring: number, parts: readonly Part[], row: number): number {
  const part = partOf(parts, row);
  return part ? rowLength(part.from, part.to, seatDepth(ring, row)) - AISLE : 0;
}

function buildSections(): Section[] {
  const sections: Section[] = [];
  let firstSeat = 0;
  TIERS.forEach((tier, ring) => {
    const isBox = tier.assigned;
    const cuts = isBox
      ? Array.from({ length: tier.sections }, (_, idx) => [boxPart(idx, tier.sections)])
      : blocks.tiers[ring].map((b) => b.parts.map(([first, last, from, to]): Part => ({ first, last, from, to })));
    const { rows } = PROFILE[ring];
    // The published number is the whole tier's: its rows share it out by their length.
    const counts = isBox ? cuts.map(() => 1) : shareOut(tier.places, cuts.flatMap((parts) => Array.from({ length: rows }, (_, row) => seatLength(ring, parts, row))));
    cuts.forEach((parts, idx) => {
      const rowCounts = counts.slice(idx * rows, (idx + 1) * rows);
      const capacity = rowCounts.reduce((a, b) => a + b, 0);
      const { from, to } = parts[parts.length - 1];
      sections.push({ index: sections.length, ring, idx, capacity, isBox, from, to, parts, rowCounts, firstSeat });
      firstSeat += capacity;
    });
  });
  return sections;
}

function seatDepth(ring: number, row: number): number {
  const p = PROFILE[ring];
  return p.depth + (row + SEAT_ON_STEP) * p.tread;
}

export const SECTIONS: readonly Section[] = buildSections();
export const SEAT_TOTAL = SECTIONS.reduce((n, s) => n + s.capacity, 0);

export function rowOf(section: Section, cell: number): { row: number; place: number } {
  let left = cell;
  for (let row = 0; row < section.rowCounts.length; row++) {
    if (left < section.rowCounts[row]) return { row, place: left };
    left -= section.rowCounts[row];
  }
  throw new Error(`Section ${section.index} has no seat ${cell}`);
}

export function cellAt(section: Section, row: number, place: number): number | null {
  const count = section.rowCounts[row];
  if (count === undefined || place < 0 || place >= count) return null;
  return section.rowCounts.slice(0, row).reduce((a, b) => a + b, 0) + place;
}

function placeInRow(section: Section, row: number, place: number): SeatPlace {
  const p = PROFILE[section.ring];
  const depth = seatDepth(section.ring, row);
  const { from } = partOf(section.parts, row) ?? section;
  const width = seatLength(section.ring, section.parts, row) / section.rowCounts[row];
  const theta = walk(from, AISLE / 2 + (place + 0.5) * width, depth);
  return { ...pointAt(theta, depth), y: p.height + row * p.rise, theta, width };
}

/** Where one seat stands. For a box, the middle of its front window, at the height people sit. */
export function seatPlace(section: Section, cell: number): SeatPlace {
  if (section.isBox) {
    const theta = (section.from + section.to) / 2;
    const p = PROFILE[section.ring];
    return { ...pointAt(theta, p.depth + 0.4), y: p.height, theta, width: BOX_WIDTH };
  }
  const { row, place } = rowOf(section, cell);
  return placeInRow(section, row, place);
}

/** Every seat of a section in order, for the drawing. */
export function sectionPlaces(section: Section): SeatPlace[] {
  if (section.isBox) return [seatPlace(section, 0)];
  return section.rowCounts.flatMap((count, row) => Array.from({ length: count }, (_, place) => placeInRow(section, row, place)));
}

/** A section first, then the ones left and right of it in its tier, all the way round. */
export function withNeighbours(section: Section): Section[] {
  const tier = SECTIONS.filter((s) => s.ring === section.ring);
  return [0, -1, 1].map((step) => tier[(section.idx + step + tier.length) % tier.length]);
}

/** Middle of a section's stand, where its label hangs and a flight to it aims. */
export function sectionCentre(section: Section): SeatPlace {
  if (section.isBox) return seatPlace(section, 0);
  return seatPlace(section, middleCell(section));
}

function middleCell(section: Section): number {
  const own = section.rowCounts.flatMap((count, row) => (count > 0 ? [row] : []));
  const row = own[Math.floor(own.length / 2)];
  return cellAt(section, row, Math.floor(section.rowCounts[row] / 2)) ?? 0;
}

/** Height of the stands' surface above a depth: the steps' front edges joined to one slope. */
export function surfaceHeight(depth: number): number {
  if (depth < 0) return 0;
  const [lower, club, upper, box] = PROFILE;
  const slope = (p: TierProfile) => p.height + ((depth - p.depth) / p.tread) * p.rise;
  const top = (p: TierProfile) => p.height + p.rows * p.rise;
  const end = (p: TierProfile) => p.depth + p.rows * p.tread;
  if (depth < end(lower)) return slope(lower);
  if (depth < club.depth) return top(lower);
  if (depth < end(club)) return slope(club);
  if (depth < box.depth) return top(club);
  if (depth < upper.depth) return box.height + BOX_HEIGHT;
  if (depth < end(upper)) return slope(upper);
  return depth < OUTER_DEPTH ? top(upper) : 0;
}

/** The section and seat under a point on the stands, or null on the pitch and outside. */
export function sectionUnder(theta: number, depth: number): Section | null {
  // The wall below a tier's first row belongs to that tier, so tapping a front edge counts.
  const found = [2, BOX_RING, 1, 0].find((r) => depth >= PROFILE[r].depth - (r === BOX_RING ? 0 : 0.5));
  if (found === undefined || depth > OUTER_DEPTH + 0.6) return null;
  // Beside the boxes there is only a wall, right behind the last row below them.
  return (found === BOX_RING ? within(BOX_RING, theta, depth) : null) ?? within(found === BOX_RING ? 1 : found, theta, depth);
}

/** The section of a tier at a place, none in an opening between two blocks. */
function within(ring: number, theta: number, depth: number): Section | null {
  const row = rowAt(ring, depth);
  return (
    SECTIONS.find((s) => {
      const part = s.ring === ring ? partOf(s.parts, row) : null;
      return part !== null && wrapTheta(theta, part.from) <= part.to;
    }) ?? null
  );
}

function rowAt(ring: number, depth: number): number {
  const p = PROFILE[ring];
  return Math.min(p.rows - 1, Math.max(0, Math.floor((depth - p.depth) / p.tread)));
}

export function cellUnder(section: Section, theta: number, depth: number): number | null {
  if (section.isBox) return 0;
  const row = rowAt(section.ring, depth);
  const part = partOf(section.parts, row);
  if (!part) return null;
  const at = seatDepth(section.ring, row);
  const width = seatLength(section.ring, section.parts, row) / section.rowCounts[row];
  return cellAt(section, row, Math.floor((rowLength(part.from, wrapTheta(theta, part.from), at) - AISLE / 2) / width));
}
