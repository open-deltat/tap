import { daily } from "../../actions/schedule-window";
import blocks from "./arena-blocks.json";

// The stadium's shape: the seed builds it, and the hosted MCP's modelling guide describes it, from
// these same values. The blocks and their numbers are the real ones, from OpenStreetMap. Rows, seat
// numbers, prices and the boxes are ours: nobody publishes the real ones.

export const NAME = "Allianz Arena";
export const EVENT_DUR = 210; // minutes

/**
 * Three tiers of blocks and a ring of boxes. Each "section" is ONE resource:
 *   - a block → capacity-N  (its seats are places: book K of N)
 *   - a box   → capacity-1  (reserved outright, assigned)
 * 66,000 seats are 131 blocks with a capacity each, not 66,000 resources.
 */
export const TIERS: {
  name: string;
  sections: number;
  /** Seats of the whole tier: the published numbers. */
  places: number;
  price: number;
  assigned: boolean;
}[] = [
  { name: "Lower Tier", sections: blocks.tiers[0].length, places: 20_000, price: 150, assigned: false },
  { name: "Middle Tier", sections: blocks.tiers[1].length, places: 24_000, price: 95, assigned: false },
  { name: "Upper Tier", sections: blocks.tiers[2].length, places: 22_000, price: 65, assigned: false },
  { name: "Premium Boxes", sections: 8, places: 8, price: 1200, assigned: true },
];

/** A section's name in Δt, which also finds it there again. */
export const sectionName = (ring: number, idx: number): string => (TIERS[ring].assigned ? `Box ${idx + 1}` : `Block ${blocks.tiers[ring][idx].block}`);

/** The most seats in one booking. */
export const MAX_SEATS = 8;

/** Two events a day, inherited by every section. */
export const EVENT_DAYS = daily([
  { h: 13, m: 0, dur: EVENT_DUR },
  { h: 19, m: 0, dur: EVENT_DUR },
]);
