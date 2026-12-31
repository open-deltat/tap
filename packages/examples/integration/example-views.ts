/**
 * One run of the site, for after-restart.integration.test.ts: with `seed` it builds the examples and
 * ends, with `read` it prints what the server sends for each one's first view. Its own process each
 * time, because a restart loses what a module kept in memory.
 */
import { readSeats as readVenueSeats } from "../src/actions/seat-view";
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
import { readSeats, readStadium } from "../src/examples/stadium/read";
import { seedTheater } from "../src/examples/theater/seed";

/** The first show of today, the one after it, and a day too far ahead to have a crowd. */
async function readShows() {
  const first = await readStadium(null);
  const next = first.shows.find((s) => first.start !== null && s.start > first.start);
  if (!next) throw new Error("the stadium has no second show");
  return { first, evening: await readSeats(next.start), farAhead: await readStadium({ at: Date.now() + 10 * 86_400_000, on: null }) };
}

const readAll = async () => ({
  airline: await readVenueSeats(await seedAirline(), null),
  theater: await readVenueSeats(await seedTheater(), null),
  cinema: await readVenueSeats(await seedCinema(), null),
  live: await readVenueSeats([await seedLive()], null),
  stadium: await readShows(),
  hotel: await readHotel(),
  restaurant: await readRestaurant(null),
  parking: await readParking(),
  availability: await readAppointments(null),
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
