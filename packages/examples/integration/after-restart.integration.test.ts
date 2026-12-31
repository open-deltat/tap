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
import { DeltaT } from "@open-deltat/client";
import { FLIGHTS } from "../src/examples/airline/structure";
import { SCREENS } from "../src/examples/cinema/structure";
import { COURSES } from "../src/examples/gym/structure";
import { ROOM_TYPES } from "../src/examples/hotel/structure";
import { FRIENDS } from "../src/examples/meet/structure";
import { FLOORS } from "../src/examples/parking/structure";
import { seatingsOf, stoolsFreeAt } from "../src/examples/restaurant/seatings";
import { BAR, SECTIONS as ROOMS } from "../src/examples/restaurant/structure";
import { TIERS } from "../src/examples/stadium/structure";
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
      STORE_PATH: join(dir, "web-store.json"),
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

  test("whatever the restaurant shows as free can be booked, all of it at once, and nothing else can", async () => {
    const { tables, bar, service } = views.restaurant;
    if (!bar) throw new Error("the restaurant has no bar");
    const dt = new DeltaT({
      host: process.env.DELTAT_INTEGRATION_HOST ?? "127.0.0.1",
      port: Number(PORT_ENV),
      database: tenant,
      password: process.env.DELTAT_INTEGRATION_PASSWORD ?? "deltat",
    });
    const seatings = seatingsOf(service.hours, tables, service.tables);
    expect(seatings.some((s) => s.free.length < tables.length)).toBe(true);
    for (const seating of seatings) {
      const { start, end, free } = seating;
      const places = [...free.map((t) => t.id), ...Array.from({ length: stoolsFreeAt(seating, bar, service.barBookings) }, () => bar.id)];
      const booked = places.length > 0 ? await dt.bookings.create(places.map((resourceId) => ({ resourceId, start, end }))) : [];
      expect(booked).toHaveLength(places.length);
      // Now everything is taken, so nothing was left out either.
      const more = await Promise.allSettled([bar, ...tables].map((place) => dt.bookings.create([{ resourceId: place.id, start, end }])));
      expect(more.filter((m) => m.status === "fulfilled")).toEqual([]);
      await Promise.all(booked.map((b) => dt.bookings.cancel(b.id)));
    }
    await dt.close();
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
    const sections = views.stadium.filter((r) => r.section);
    expect(sections).toHaveLength(TIERS.reduce((n, t) => n + t.sections, 0));
    for (const [ring, tier] of TIERS.entries()) {
      const inTier = sections.filter((r) => r.section?.ring === ring);
      expect(inTier.map((r) => r.section?.idx)).toEqual(Array.from({ length: tier.sections }, (_, idx) => idx));
      expect(inTier.every((r) => r.price === tier.price && r.capacity === tier.capacity)).toBe(true);
    }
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
