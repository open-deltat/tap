/**
 * Live-server suite for the examples on the search page, against a real deltat: their times are free
 * when they are offered, one taken a moment ago is not offered again, and they are gone as soon as a
 * real place matches. Gated and run like calendar-search.integration.test.ts.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { DeltaT } from "@open-deltat/client";
import { noPayments } from "../src/lib/__tests__/meeting-fixtures";
import { openBookingDetailsStore } from "../src/lib/booking-details";
import { searchCalendars, type SearchQuery } from "../src/lib/calendar-search";
import { noGuestNotes } from "../src/lib/guest-mail";
import { createMyCalendars } from "../src/lib/my-calendars";
import { openOpenHolds } from "../src/lib/open-holds";
import { openBookableRegistry } from "../src/lib/public-bookables";
import { standIns } from "../src/lib/search-day";
import { searchExamples, type SearchExampleId } from "../src/lib/search-examples";

const PORT_ENV = process.env.DELTAT_INTEGRATION_PORT;
const enabled = PORT_ENV !== undefined && PORT_ENV !== "";
const scratchDir = enabled ? mkdtempSync(join(tmpdir(), "tap-examples-it-")) : "";

const HOUR = 3_600_000;
const OWNER = "https://issuer.test#owner";
const NEAR_COLOGNE: SearchQuery = { lat: 50.94, lon: 6.96, km: 5, kind: null, maxPriceCents: null, day: null, days: 7, from: "00:00", to: "24:00" };

/** A fresh tenant each: the examples never share one with people's calendars. */
const connect = () =>
  new DeltaT({
    host: process.env.DELTAT_INTEGRATION_HOST ?? "127.0.0.1",
    port: Number(PORT_ENV),
    database: `examples${randomUUID().replaceAll("-", "")}`,
    password: process.env.DELTAT_INTEGRATION_PASSWORD ?? "deltat",
  });

afterAll(() => {
  if (enabled) rmSync(scratchDir, { recursive: true, force: true });
});

async function examples() {
  const dt = connect();
  const doctor = await dt.resources.create({ name: "Dr. Example" });
  const opens = Math.ceil(Date.now() / HOUR) * HOUR + 24 * HOUR;
  await dt.rules.create([{ resourceId: doctor.id, start: opens, end: opens + 3 * HOUR, blocking: false }]);
  const idsOf = async (id: SearchExampleId) => (id === "availability" ? [doctor.id] : null);
  const search = () => searchExamples({ dt, idsOf, now: Date.now }, NEAR_COLOGNE, "UTC");
  return { dt, doctor, opens, search, starts: async () => (await search()).flatMap((hit) => hit.times.map((t) => (t.start - opens) / HOUR)) };
}

describe.skipIf(!enabled)("the examples on the search page, over a live deltat", () => {
  test("of twenty people who take the same offered time one gets it, and it is not offered again", async () => {
    const { dt, doctor, search, starts } = await examples();
    expect(await starts()).toEqual([0, 0.5, 1, 1.5, 2, 2.5]);
    const offered = (await Promise.all(Array.from({ length: 20 }, search))).flatMap((hits) => hits[0]?.times[1] ?? []);
    expect(offered).toHaveLength(20);
    const taken = await Promise.allSettled(offered.map((t) => dt.bookings.create([{ resourceId: doctor.id, start: t.start, end: t.end, label: "Appointment" }])));
    expect(taken.filter((t) => t.status === "fulfilled")).toHaveLength(1);
    expect(await starts()).toEqual([0, 1, 1.5, 2, 2.5]);
  });

  test("they stand in until a real place matches, and never beside it", async () => {
    const { search } = await examples();
    const dt = connect();
    const file = (name: string) => join(scratchDir, `${name}-${randomUUID()}.json`);
    const registry = openBookableRegistry(file("registry"));
    const calendars = createMyCalendars({
      dt,
      registry,
      openHolds: openOpenHolds(file("holds")),
      details: openBookingDetailsStore(file("details")),
      payments: noPayments,
      mail: noGuestNotes,
      bookingBase: null,
      revokePasses: async () => ({ ok: true, value: 0 }),
    });
    const page = async () => {
      const real = await searchCalendars({ dt, registry, now: Date.now }, NEAR_COLOGNE);
      if (!real.ok) throw new Error(real.error);
      const { real: shown, examples: beside } = await standIns({ ...real.value, elsewhere: [] }, search);
      return { real: shown.hits.map((h) => h.name), examples: beside.map((e) => e.name) };
    };
    expect(await page()).toEqual({ real: [], examples: ["Dr. Sarah Chen"] });

    const allDay = [{ start: "00:00", end: "23:00" }];
    const court = await calendars.create(OWNER, { name: "Test court", timezone: "Europe/Berlin", slotMinutes: 60, week: { 0: allDay, 1: allDay, 2: allDay, 3: allDay, 4: allDay, 5: allDay, 6: allDay } });
    if (!court.ok) throw new Error(court.error);
    const list = (listing: Parameters<typeof calendars.setListing>[2]) => calendars.setListing(OWNER, court.value.id, listing);
    await list({ kind: "sport/tennis-court", place: "Test club, Cologne", lat: 50.94, lon: 6.96 });
    expect(await page()).toEqual({ real: ["Test court"], examples: [] });

    await list(null);
    expect((await page()).examples).toEqual(["Dr. Sarah Chen"]);
  });
});
