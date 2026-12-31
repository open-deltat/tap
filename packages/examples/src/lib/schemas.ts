import type { Resource as DeltaTResource } from "@open-deltat/client";

export type {
  Rule,
  Booking,
  Hold,
  AvailabilitySlot,
} from "@open-deltat/client";

/** Oval-layout descriptor for stadium sections (a UI concern deltat doesn't track). */
export interface SectionLayout {
  tier: string; // e.g. "Lower Bowl"
  ring: number; // 0 = innermost ring
  idx: number; // position within the ring
  ringCount: number; // sections in this ring
  assigned: boolean; // true = capacity-1 premium box, false = capacity-N pool
}

/** What the confirmation of a booking says about what was booked. */
export type BookedResource = Pick<DeltaTResource, "id" | "name" | "capacity"> & { bufferMinutes: number };

/** One of the stadium's resources: Δt's row, with its price and its place in the oval. */
export type Resource = DeltaTResource & { bufferMinutes: number; price: number | null; section?: SectionLayout };

export interface ResourceMeta {
  slotMinutes: number;
  price: number | null;
  section?: SectionLayout;
}
