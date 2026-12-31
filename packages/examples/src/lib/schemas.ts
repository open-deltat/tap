import type { Resource } from "@open-deltat/client";

export type {
  Rule,
  Booking,
  Hold,
  AvailabilitySlot,
} from "@open-deltat/client";

/** What the confirmation of a booking says about what was booked. */
export type BookedResource = Pick<Resource, "id" | "name" | "capacity"> & { bufferMinutes: number };
