"use client";

import { Connected, type FirstView } from "../../components/connected";
import type { RestaurantView } from "./read";
import { RestaurantReservation } from "./restaurant-reservation";

export default function RestaurantExample({ first }: { first: FirstView<RestaurantView> }) {
  return <Connected first={first}>{(view) => <RestaurantReservation first={view} />}</Connected>;
}
