/**
 * One run of the site, for after-restart.integration.test.ts: with `seed` it builds the examples and
 * ends, with `read` it prints what the server sends for each one's first view. Its own process each
 * time, because a restart loses what a module kept in memory.
 */
import { getResources } from "../src/actions/resources";
import { readSeats } from "../src/actions/seat-view";
import { seedAirline } from "../src/examples/airline/seed";
import { readAppointments } from "../src/examples/availability/read";
import { readBuilder } from "../src/examples/builder/read";
import { seedCinema } from "../src/examples/cinema/seed";
import { readGym } from "../src/examples/gym/read";
import { readHotel } from "../src/examples/hotel/read";
import { seedLive } from "../src/examples/live/seed";
import { readMeet } from "../src/examples/meet/read";
import { readParking } from "../src/examples/parking/read";
import { readRestaurant } from "../src/examples/restaurant/read";
import { SEEDS } from "../src/examples/seeds";
import { seedTheater } from "../src/examples/theater/seed";
import { readAsked } from "../src/lib/asked";

const NOTHING_ASKED = readAsked({});

const readAll = async () => ({
  airline: await readSeats(await seedAirline(), NOTHING_ASKED),
  theater: await readSeats(await seedTheater(), NOTHING_ASKED),
  cinema: await readSeats(await seedCinema(), NOTHING_ASKED),
  live: await readSeats([await seedLive()], NOTHING_ASKED),
  stadium: await getResources(),
  hotel: await readHotel(),
  restaurant: await readRestaurant(NOTHING_ASKED),
  parking: await readParking(),
  availability: await readAppointments(NOTHING_ASKED),
  meet: await readMeet(),
  gym: await readGym(),
  builder: await readBuilder(),
});

export type ExampleViews = Awaited<ReturnType<typeof readAll>>;

if (import.meta.main) {
  if (process.argv[2] === "seed") {
    for (const seed of Object.values(SEEDS)) await seed();
  } else {
    await Bun.write(Bun.stdout, JSON.stringify(await readAll()));
  }
  process.exit(0);
}
