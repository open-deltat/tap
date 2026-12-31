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
import { SECTIONS } from "../src/examples/stadium/bowl";
import { crowdIn } from "../src/examples/stadium/crowd";
import { readSeats, readStadium, type OpenStadium, type Show } from "../src/examples/stadium/read";
import { sellSeats } from "../src/examples/stadium/sell";
import { seedTheater } from "../src/examples/theater/seed";
import { readAsked } from "../src/lib/asked";
import { dt } from "../src/lib/deltat";

const NOTHING_ASKED = readAsked({});

/** The first show of today, the one after it, and a day too far ahead to have a crowd. */
async function readShows() {
  const first = await readStadium(NOTHING_ASKED);
  const next = first.shows.find((s) => first.start !== null && s.start > first.start);
  if (!next) throw new Error("the stadium has no second show");
  const evening = await readSeats(next.start);
  const farAhead = await readStadium({ at: Date.now() + 10 * 86_400_000 });
  return { first, evening, farAhead, sales: await sellTwice(farAhead, next) };
}

/** Two visitors after the same seat and the same box, on a day without a crowd, and one after a seat of the crowd. */
async function sellTwice({ shows, stands }: OpenStadium, evening: Show) {
  const empty = shows[0];
  const sell = async (index: number, show: Show, cells: number[]) => {
    const stand = stands[index];
    if (!stand) throw new Error("a stand is missing");
    return sellSeats(SECTIONS[index], stand, show, cells);
  };
  const box = SECTIONS.length - 1;
  const seat = await Promise.all([sell(0, empty, [4, 5]), sell(0, empty, [5, 6])]);
  const boxes = await Promise.all([sell(box, empty, [0]), sell(box, empty, [0])]);
  const crowd = await Promise.all(crowdIn(SECTIONS[0], evening.start).slice(0, 12).map((cell) => sell(0, evening, [cell])));
  for (const sale of [...seat, ...boxes]) if (sale.kind === "sold") for (const b of sale.bookings) await dt.bookings.cancel(b.id);
  return { seat, boxes, crowd };
}

const readAll = async () => ({
  airline: await readVenueSeats(await seedAirline(), NOTHING_ASKED),
  theater: await readVenueSeats(await seedTheater(), NOTHING_ASKED),
  cinema: await readVenueSeats(await seedCinema(), NOTHING_ASKED),
  live: await readVenueSeats([await seedLive()], NOTHING_ASKED),
  stadium: await readShows(),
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
