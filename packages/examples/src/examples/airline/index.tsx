"use client";

import type { SeatView } from "../../actions/seat-view";
import type { FirstView } from "../../components/connected";
import { SeatBookingPage } from "../../components/seat-booking-page";

export default function AirlineExample({ first }: { first: FirstView<SeatView> }) {
  return <SeatBookingPage first={first} primitive={{ label: "Hold a seat, then book it", specId: "AVAIL-02" }} />;
}
