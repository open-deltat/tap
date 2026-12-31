import type { ComponentType } from "react";
import { connection } from "next/server";
import type { FirstView } from "../components/connected";
import { readSeats } from "../actions/seat-view";
import { readAsked, type Asked } from "../lib/asked";
import type { ExampleId } from "./config";
import * as inBrowser from "./in-browser";
import { seedAirline } from "./airline/seed";
import { seedTheater } from "./theater/seed";
import { seedCinema } from "./cinema/seed";
import { GUEST_DAYS } from "./cinema/structure";
import { readStadium } from "./stadium/read";
import { readHotel } from "./hotel/read";
import { readRestaurant } from "./restaurant/read";
import { readParking } from "./parking/read";
import { readAppointments } from "./availability/read";
import { readMeet } from "./meet/read";
import { seedLive } from "./live/seed";
import { readGym } from "./gym/read";
import { readBuilder } from "./builder/read";

/** `asked` is what the address asks for, so that the first view already has it. */
type ExamplePage = ComponentType<{ asked?: Asked }>;

const NOTHING_ASKED = readAsked({});

/**
 * An example with its first view already on the way: the server reads it while the page goes out, so
 * the browser has nothing to ask. Not awaited, because the page should not wait for Δt.
 */
function withFirstView<T>(Example: ComponentType<{ first: FirstView<T> }>, read: (asked: Asked) => Promise<T>): ExamplePage {
  return async function ExampleWithFirstView({ asked = NOTHING_ASKED }) {
    // A stored page would show what was free when it was stored.
    await connection();
    const first = read(asked).catch((err: unknown) => {
      console.error("an example could not be read:", err);
      return null;
    });
    return <Example first={first} />;
  };
}

/** Every example, ready to put on a page. For server components. */
export const EXAMPLES: Record<ExampleId, ExamplePage> = {
  airline: withFirstView(inBrowser.Airline, async (asked) => readSeats(await seedAirline(), asked)),
  theater: withFirstView(inBrowser.Theater, async (asked) => readSeats(await seedTheater(), asked)),
  cinema: withFirstView(inBrowser.Cinema, async (asked) => readSeats(await seedCinema(), asked, GUEST_DAYS)),
  live: withFirstView(inBrowser.Live, async () => readSeats([await seedLive()], NOTHING_ASKED)),
  stadium: withFirstView(inBrowser.Stadium, readStadium),
  hotel: withFirstView(inBrowser.Hotel, readHotel),
  restaurant: withFirstView(inBrowser.Restaurant, readRestaurant),
  parking: withFirstView(inBrowser.Parking, readParking),
  availability: withFirstView(inBrowser.Availability, readAppointments),
  meet: withFirstView(inBrowser.Meet, readMeet),
  gym: withFirstView(inBrowser.Gym, readGym),
  builder: withFirstView(inBrowser.Builder, readBuilder),
};
