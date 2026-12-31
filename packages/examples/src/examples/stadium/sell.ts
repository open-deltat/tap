import { sqlstateOf, type Booking } from "@open-deltat/client";
import { encodeTime } from "ulid";
import { dt } from "../../lib/deltat";
import type { Section } from "./bowl";
import type { Show, Stand } from "./read";
import { seatLabel, seatName } from "./seat-names";
import { bookedCells } from "./seat-states";

/** `seats` are the ones somebody else has. None: they were just given back, so another try can work. */
export type Sale = { kind: "sold"; bookings: Booking[] } | { kind: "taken"; seats: string[] };

/**
 * One id for one seat at one show. A stand sells places, so Δt would let two people have the same
 * seat; it never lets two bookings have the same id, so whoever comes second is refused.
 */
export function seatBookingId(section: Section, start: number, cell: number): string {
  return `${encodeTime(start)}${String(section.index).padStart(8, "0")}${String(cell).padStart(8, "0")}`;
}

/** All of the seats or none of them, one booking each, so that each is drawn where it was picked. */
export async function sellSeats(section: Section, stand: Stand, { start, end }: Show, cells: readonly number[]): Promise<Sale> {
  const findTaken = async () => {
    const booked = bookedCells(section, (await dt.bookings.getMany([stand.id], { start, end }))[stand.id] ?? []);
    return cells.filter((cell) => booked.has(cell)).map((cell) => seatName(section, cell));
  };

  // A group in the crowd has several seats under one id, so for those only the labels tell.
  const taken = await findTaken();
  if (taken.length > 0) return { kind: "taken", seats: taken };
  try {
    const rows = cells.map((cell) => ({ id: seatBookingId(section, start, cell), resourceId: stand.id, start, end, label: seatLabel(section, stand.name, seatName(section, cell)) }));
    return { kind: "sold", bookings: await dt.bookings.create(rows) };
  } catch (err) {
    const state = sqlstateOf(err);
    // The id is there already, or the one place of a box is gone.
    if (state === "23505" || state === "40001") return { kind: "taken", seats: await findTaken() };
    throw err;
  }
}
