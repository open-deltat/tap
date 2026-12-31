import type { BookedResource } from "./schemas";

export interface SeatInfo extends BookedResource {
  name: string;
}

export interface SeatSection {
  id: string;
  name: string;
  price: number | null;
  seats: SeatInfo[];
}

export function allSeatIds(sections: SeatSection[]): string[] {
  return sections.flatMap((s) => s.seats.map((seat) => seat.id));
}
