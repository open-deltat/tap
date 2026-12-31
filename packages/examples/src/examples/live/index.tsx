"use client";

import type { SeatView } from "../../actions/seat-view";
import { Connected, type FirstView } from "../../components/connected";
import { LiveRoom } from "./live-room";

export default function LiveExample({ first }: { first: FirstView<SeatView> }) {
  return <Connected first={first}>{(view) => <LiveRoom first={view.venue} />}</Connected>;
}
