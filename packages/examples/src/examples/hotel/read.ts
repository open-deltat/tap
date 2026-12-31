import { getMultiResourceBookings } from "../../actions/bookings";
import type { Booking } from "../../lib/schemas";
import { ensureHotel, type HotelRoomType } from "./seed";

export interface HotelView {
  rootId: string;
  rooms: HotelRoomType[];
  /** By room type. */
  bookings: Record<string, Booking[]>;
}

export async function readHotel(): Promise<HotelView> {
  const { rootId, rooms } = await ensureHotel();
  return { rootId, rooms, bookings: await getMultiResourceBookings(rooms.map((r) => r.id)) };
}
