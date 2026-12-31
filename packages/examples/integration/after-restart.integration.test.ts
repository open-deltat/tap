/**
 * Live-server suite for the examples after a restart of the site: Δt still has their calendars, so no
 * seed runs again, and nothing the first run kept outside Δt is there any more. Every example must
 * still show its table sizes, prices, layout and times. Gated like the other live suites.
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { FLIGHTS } from "../src/examples/airline/structure";
import { SCREENS } from "../src/examples/cinema/structure";
import { COURSES } from "../src/examples/gym/structure";
import { ROOM_TYPES } from "../src/examples/hotel/structure";
import { FRIENDS } from "../src/examples/meet/structure";
import { FLOORS } from "../src/examples/parking/structure";
import { BAR, SECTIONS as ROOMS } from "../src/examples/restaurant/structure";
import { SECTIONS as STANDS } from "../src/examples/stadium/bowl";
import { crowdIn } from "../src/examples/stadium/crowd";
import { unpackCells } from "../src/examples/stadium/seat-states";
import { sectionName } from "../src/examples/stadium/structure";
import { SECTIONS } from "../src/examples/theater/structure";
import type { ExampleViews } from "./example-views";

const PORT_ENV = process.env.DELTAT_INTEGRATION_PORT;
const enabled = PORT_ENV !== undefined && PORT_ENV !== "";

const tenant = `restart${randomUUID().replaceAll("-", "")}`;

/** The site's own process, with nothing from an earlier one but what is in Δt. */
async function site(what: "seed" | "read"): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "tap-restart-it-"));
  const run = Bun.spawn(["bun", join(import.meta.dir, "example-views.ts"), what], {
    cwd: dir,
    env: {
      ...process.env,
      DELTAT_HOST: process.env.DELTAT_INTEGRATION_HOST ?? "127.0.0.1",
      DELTAT_PORT: PORT_ENV,
      DELTAT_PASSWORD: process.env.DELTAT_INTEGRATION_PASSWORD ?? "deltat",
      DELTAT_DB: tenant,
      DATA_DIR: dir,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text(), run.exited]);
  rmSync(dir, { recursive: true, force: true });
  if (code !== 0) throw new Error(`the site could not ${what} the examples: ${err}`);
  return out;
}

describe.skipIf(!enabled)("the examples after a restart, over a live deltat", () => {
  let views: ExampleViews;
  beforeAll(async () => {
    await site("seed");
    await Promise.all([site("read"), site("read")]);
    views = JSON.parse(await site("read"));
  });

  test("the restaurant's tables seat what they are built for, and eight guests get no table for two", () => {
    const { tables, bar, service } = views.restaurant;
    const sizes = tables.map(({ section, name, maxGuests }) => ({ section, name, maxGuests }));
    expect(sizes).toEqual(ROOMS.flatMap((room) => room.tables.map((t) => ({ section: room.name, ...t }))));
    expect(tables.filter((t) => t.maxGuests >= 8).map((t) => t.name)).toEqual(["D6", "VIP1", "VIP2"]);
    expect(bar?.capacity).toBe(BAR.capacity);
    expect(service.hours.length).toBeGreaterThan(0);
    expect(tables.some((t) => service.tables[t.id].length > 0)).toBe(true);
  });

  test("every seat has its price", () => {
    const prices = ({ venue }: ExampleViews["airline"]) => venue.sections.map(({ name, price }) => ({ name, price }));
    expect(prices(views.airline)).toEqual(FLIGHTS[0].cabins.map(({ name, price }) => ({ name, price })));
    expect(prices(views.theater)).toEqual(SECTIONS.map(({ name, price }) => ({ name, price })));
    expect(views.cinema.venues.map((v) => v.name)).toEqual(SCREENS.map((s, i) => `Screen ${i + 1} · ${s.film}`));
    // Both show the cinema's first screen.
    for (const { venue } of [views.cinema, views.live]) expect(venue.sections.map((s) => s.price)).toEqual([SCREENS[0].price]);
    for (const { venue } of [views.airline, views.theater, views.cinema, views.live]) {
      expect(venue.sections.every((s) => s.seats.length > 0)).toBe(true);
      expect(Object.keys(venue.seats.availability).length).toBeGreaterThan(0);
    }
    expect(views.parking.floors.map((f) => f.zones.map(({ name, capacity, price }) => ({ name, capacity, price })))).toEqual(FLOORS.map((f) => f.zones));
  });

  test("the stadium has every section where it stands", () => {
    const { stands } = views.stadium.first;
    expect(stands.map((s) => s?.name)).toEqual(STANDS.map((s) => sectionName(s.ring, s.idx)));
    expect(new Set(stands.map((s) => s?.id)).size).toBe(STANDS.length);
  });

  test("two first visitors at once sell the stadium's seats once, and only for a show that is near", () => {
    const seatsAt = ({ seats }: ExampleViews["stadium"]["evening"]) => seats.map((s) => unpackCells(s?.taken ?? []));
    const crowdAt = (start: number | null) => STANDS.map((s) => crowdIn(s, start ?? 0));
    const { first, evening, farAhead } = views.stadium;
    for (const show of [first, evening]) {
      expect(seatsAt(show).flat().length).toBeGreaterThan(20_000);
      expect(seatsAt(show)).toEqual(crowdAt(show.start));
    }
    expect(farAhead.start).toBeGreaterThan(Date.now());
    expect(seatsAt(farAhead).flat()).toEqual([]);
  });

  test("of two visitors after one stadium seat or box, one gets it, and nobody gets a seat of the crowd", () => {
    const { seat, boxes, crowd } = views.stadium.sales;
    for (const [pair, places] of [[seat, 2], [boxes, 1]] as const) {
      const [sold, ...more] = pair.filter((s) => s.kind === "sold");
      expect(sold.bookings).toHaveLength(places);
      expect(more).toEqual([]);
    }
    expect(seat.flatMap((s) => (s.kind === "taken" ? s.seats : []))).toEqual(["A6"]);
    expect(crowd.map((s) => s.kind)).toEqual(crowd.map(() => "taken"));
  });

  test("the others have their rooms, people and times", () => {
    expect(views.hotel.rooms.map(({ name, capacity }) => ({ name, capacity }))).toEqual([...ROOM_TYPES]);
    expect(Object.values(views.hotel.bookings).flat().length).toBeGreaterThan(0);
    expect(views.availability.open.length).toBeGreaterThan(0);
    expect(views.meet.perFriend).toHaveLength(FRIENDS.length);
    expect(views.meet.shared.length).toBeGreaterThan(0);
    expect(new Set(views.gym.schedule.classes.map((c) => c.title))).toEqual(new Set(COURSES.map((c) => c.name)));
    expect(views.builder.free.length).toBeGreaterThan(0);
  });
});
