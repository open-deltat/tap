"use client";

import { Connected, type FirstView } from "../../components/connected";
import { ParkingGarage } from "./parking-garage";
import type { ParkingView } from "./read";

export default function ParkingExample({ first }: { first: FirstView<ParkingView> }) {
  return <Connected first={first}>{(view) => <ParkingGarage first={view} />}</Connected>;
}
