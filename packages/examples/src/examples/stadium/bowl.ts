// The stands: how each tier rises, where its sections begin and end, and where every single seat
// stands. Pure numbers in metres (y is up), so drawing, tapping and seat names share one source.

import { END, START, pointAt, rowLength, walk } from "./oval";
import { TIERS } from "./structure";

/** The premium boxes' ring: one glass room each, between the two upper stands. */
export const BOX_RING = 3;
const AISLE = 1.2;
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

/** Indexed by ring. Rows of the box ring are not steps: it is a storey of glass rooms. */
export const PROFILE: readonly TierProfile[] = [
  { depth: 0, height: 1.3, rows: 43, tread: 0.8, rise: 0.37 },
  { depth: 36.6, height: 19.6, rows: 10, tread: 0.9, rise: 0.5 },
  { depth: 49.4, height: 29.2, rows: 19, tread: 0.86, rise: 0.6 },
  { depth: 45.6, height: 24.9, rows: 1, tread: 3.2, rise: 0 },
];

export const BOX_HEIGHT = 3.5;
/** Outer edge of the seats, where the outer wall stands. */
export const OUTER_DEPTH = PROFILE[2].depth + PROFILE[2].rows * PROFILE[2].tread + 2.4;

export interface Section {
  /** Position in the whole stadium's list of sections. */
  index: number;
  ring: number;
  idx: number;
  capacity: number;
  isBox: boolean;
  from: number;
  to: number;
  /** Seats in each row, front to back. A box has one row of one. */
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

function middle(p: TierProfile): number {
  return p.depth + (p.rows * p.tread) / 2;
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
function boxSpan(idx: number, count: number): { from: number; to: number } {
  const perSide = count / 2;
  const side = idx < perSide ? Math.PI * 1.5 : Math.PI / 2;
  const depth = PROFILE[BOX_RING].depth;
  const centre = ((idx % perSide) - (perSide - 1) / 2) * (BOX_WIDTH + BOX_GAP);
  const metres = rowLength(side - 0.1, side, depth) / 0.1;
  const at = (offset: number) => side + (centre + offset) / metres;
  return { from: at(-BOX_WIDTH / 2), to: at(BOX_WIDTH / 2) };
}

function buildSections(): Section[] {
  const sections: Section[] = [];
  let firstSeat = 0;
  TIERS.forEach((tier, ring) => {
    const p = PROFILE[ring];
    const around = rowLength(START, END, middle(p));
    for (let idx = 0; idx < tier.sections; idx++) {
      const isBox = tier.assigned;
      const span = isBox
        ? boxSpan(idx, tier.sections)
        : {
            from: walk(START, (around * idx) / tier.sections, middle(p)),
            to: idx === tier.sections - 1 ? END : walk(START, (around * (idx + 1)) / tier.sections, middle(p)),
          };
      const lengths = Array.from({ length: p.rows }, (_, row) => rowLength(span.from, span.to, seatDepth(ring, row)) - AISLE);
      sections.push({
        index: sections.length,
        ring,
        idx,
        capacity: tier.capacity,
        isBox,
        ...span,
        rowCounts: isBox ? [1] : shareOut(tier.capacity, lengths),
        firstSeat,
      });
      firstSeat += tier.capacity;
    }
  });
  return sections;
}

function seatDepth(ring: number, row: number): number {
  const p = PROFILE[ring];
  return p.depth + (row + SEAT_ON_STEP) * p.tread;
}

export const SECTIONS: readonly Section[] = buildSections();
export const SEAT_TOTAL = SECTIONS.reduce((n, s) => n + s.capacity, 0);

export function sectionFor(ring: number, idx: number): Section | null {
  return SECTIONS.find((s) => s.ring === ring && s.idx === idx) ?? null;
}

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
  const width = (rowLength(section.from, section.to, depth) - AISLE) / section.rowCounts[row];
  const theta = walk(section.from, AISLE / 2 + (place + 0.5) * width, depth);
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
  const row = Math.floor(section.rowCounts.length / 2);
  return placeInRow(section, row, Math.floor(section.rowCounts[row] / 2));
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
  if (found === BOX_RING) {
    // The boxes on the north side lie across the place where a turn begins and ends.
    const within = (s: Section, t: number) => t >= s.from && t <= s.to;
    const box = SECTIONS.find((s) => s.isBox && (within(s, theta) || within(s, theta + 2 * Math.PI)));
    if (box) return box;
  }
  // Beside the boxes there is only a wall, right behind the club's last row.
  const ring = found === BOX_RING ? 1 : found;
  const count = TIERS[ring].sections;
  const mid = middle(PROFILE[ring]);
  const share = rowLength(START, theta, mid) / rowLength(START, END, mid);
  return sectionFor(ring, Math.min(count - 1, Math.floor(share * count)));
}

export function cellUnder(section: Section, theta: number, depth: number): number | null {
  if (section.isBox) return 0;
  const p = PROFILE[section.ring];
  const row = Math.min(p.rows - 1, Math.max(0, Math.floor((depth - p.depth) / p.tread)));
  const at = seatDepth(section.ring, row);
  const width = (rowLength(section.from, section.to, at) - AISLE) / section.rowCounts[row];
  return cellAt(section, row, Math.floor((rowLength(section.from, theta, at) - AISLE / 2) / width));
}
