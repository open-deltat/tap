// Who has a ticket before any visitor comes: the same people on every server and after every restart.

import { chance, stadiumDemand } from "@open-deltat/shared/busy-hours";
import type { Section } from "./bowl";

/** People come in parties of up to this many and sit side by side. */
const LARGEST_PARTY = 8;
/** Of eight boxes, some are still free in the evening. */
const BOX_SHARE = 0.7;

/** How much of a stand is sold. It sells better the closer it is to the halfway line, and above 1 it is full. */
function soldShare(section: Section, start: number): number {
  const demand = stadiumDemand(new Date(start).getHours());
  if (section.isBox) return demand * BOX_SHARE;
  const besideThePitch = Math.abs(Math.sin((section.from + section.to) / 2));
  return demand * (0.65 + 0.3 * besideThePitch + 0.14 * chance(`${start} ${section.index} luck`));
}

/** The seats of a section that are sold for the show at `start`. */
export function crowdIn(section: Section, start: number): number[] {
  const share = soldShare(section, start);
  const cells: number[] = [];
  for (let first = 0; first < section.capacity; ) {
    const party = `${start} ${section.index} ${first}`;
    const next = Math.min(section.capacity, first + 1 + Math.floor(chance(`${party} size`) * LARGEST_PARTY));
    if (chance(party) < share) for (let cell = first; cell < next; cell++) cells.push(cell);
    first = next;
  }
  return cells;
}
