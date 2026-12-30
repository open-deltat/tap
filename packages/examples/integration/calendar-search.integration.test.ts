/**
 * Live-server suite for search against a real deltat: what the unit tests cannot reach is that the
 * times it offers are the ones a person can really hold, a moment after somebody else took one.
 *
 * It drives the functions the page, the dashboard and the hosted MCP call. Gated on
 * DELTAT_INTEGRATION_PORT like the suites beside it:
 *   DELTAT_INTEGRATION_PORT=5445 DELTAT_INTEGRATION_PASSWORD=verify \
 *     bun test packages/examples/integration/
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { DeltaT } from "@open-deltat/client";
import { commitHold, holdSlot, openTime, releaseHold } from "../src/lib/bookable-service";
import { openBookingDetailsStore } from "../src/lib/booking-details";
import { MAX_RESULTS, searchCalendars, type SearchQuery } from "../src/lib/calendar-search";
import { kmBetween } from "../src/lib/geo-grid";
import { noGuestNotes } from "../src/lib/guest-mail";
import { KIND_NAMES, kindMatches } from "../src/lib/listings";
import { createMyCalendars } from "../src/lib/my-calendars";
import { openMeetingRequestStore } from "../src/lib/meeting-requests";
import { openOpenHolds } from "../src/lib/open-holds";
import { openBookableRegistry, type BookableRegistry } from "../src/lib/public-bookables";
import { sliceIntoSlots, slotReadStart } from "../src/lib/slots";
import { noPayments } from "../src/lib/__tests__/meeting-fixtures";

const PORT_ENV = process.env.DELTAT_INTEGRATION_PORT;
const enabled = PORT_ENV !== undefined && PORT_ENV !== "";
const scratchDir = enabled ? mkdtempSync(join(tmpdir(), "tap-search-it-")) : "";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const OWNER = "https://issuer.test#owner";
const ANNA = "https://issuer.test#anna";
const COURT = { kind: "sport/tennis-court", place: "Court 1, Cologne", lat: 50.94, lon: 6.96 };
const HERE: SearchQuery = { lat: 50.94, lon: 6.96, km: 5, kind: null, maxPriceCents: null, day: null, days: 7, from: "00:00", to: "24:00" };

const clients: DeltaT[] = [];
/** A fresh tenant per test (database = tenant in deltat), so no test sees another's calendars. */
function connect(): DeltaT {
  const dt = new DeltaT({
    host: process.env.DELTAT_INTEGRATION_HOST ?? "127.0.0.1",
    port: Number(PORT_ENV),
    database: `search${randomUUID().replaceAll("-", "")}`,
    password: process.env.DELTAT_INTEGRATION_PASSWORD ?? "deltat",
  });
  clients.push(dt);
  return dt;
}

function must<T>(outcome: { ok: true; value: T } | { ok: false; error: string }): T {
  if (!outcome.ok) throw new Error(`expected ok, got: ${outcome.error}`);
  return outcome.value;
}

function site() {
  const dt = connect();
  const file = (name: string) => join(scratchDir, `${name}-${randomUUID()}.json`);
  const registry = openBookableRegistry(file("registry"));
  const booking = { dt, registry, openHolds: openOpenHolds(file("holds")), requests: openMeetingRequestStore(file("requests")), details: openBookingDetailsStore(file("details")), payments: noPayments, mail: noGuestNotes };
  const calendars = createMyCalendars({ ...booking,bookingBase: null, revokePasses: async () => ({ ok: true, value: 0 }) });
  const allDay = [{ start: "00:00", end: "23:00" }];
  const create = async (name: string) =>
    must(await calendars.create(OWNER, { name, timezone: "Europe/Berlin", slotMinutes: 60, week: { 0: allDay, 1: allDay, 2: allDay, 3: allDay, 4: allDay, 5: allDay, 6: allDay } })).id;
  const search = async (query: Partial<SearchQuery> = {}) => must(await searchCalendars({ dt, registry, now: Date.now }, { ...HERE, ...query }));
  return { dt, registry, booking, calendars, create, search };
}

afterAll(() => {
  if (!enabled) return;
  // The clients own connections that would keep the process alive; bun test ends them with it.
  rmSync(scratchDir, { recursive: true, force: true });
});

describe.skipIf(!enabled)("search over a live deltat", () => {
  test("a calendar is found only while its owner lists it, and only its owner can", async () => {
    const { calendars, create, search } = site();
    const court = await create("Court");
    await create("Private diary");
    expect((await search()).hits).toEqual([]);

    expect((await calendars.setListing(ANNA, court, COURT)).ok).toBe(false);
    expect((await search()).hits).toEqual([]);

    must(await calendars.setListing(OWNER, court, COURT));
    expect((await search()).hits.map((h) => h.name)).toEqual(["Court"]);

    must(await calendars.setListing(OWNER, court, null));
    expect((await search()).hits).toEqual([]);

    must(await calendars.setListing(OWNER, court, COURT));
    must(await calendars.delete(OWNER, court));
    expect((await search()).hits).toEqual([]);
  });

  test("a time taken a moment ago is not offered, held or booked, and comes back when it is let go", async () => {
    const { booking, calendars, create, search } = site();
    const court = await create("Court");
    must(await calendars.setListing(OWNER, court, COURT));
    // Two days on, which starts at 00:00 whatever the hour is now. The last slot of today has none right after it.
    const day = new Date(Date.now() + 2 * DAY).toISOString().slice(0, 10);
    const next = async () => (await search({ day })).hits[0]?.slots[0];

    const slot = await next();
    if (!slot) throw new Error("expected a free time");
    const held = must(await holdSlot(booking, court, slot.start, slot.end, ANNA));
    expect(await next()).toEqual({ start: slot.end, end: slot.end + HOUR, spots: null, needsApproval: false });
    await releaseHold(booking, court, held.holdId);
    expect(await next()).toEqual(slot);

    const again = must(await holdSlot(booking, court, slot.start, slot.end, ANNA));
    must(await commitHold(booking, court, again.holdId, "Anna", null, ANNA));
    expect(await next()).toEqual({ start: slot.end, end: slot.end + HOUR, spots: null, needsApproval: false });
  });

  test("of twenty people who found the same time, one gets it", async () => {
    const { booking, calendars, create, search } = site();
    const court = await create("Court");
    must(await calendars.setListing(OWNER, court, COURT));
    const found = await Promise.all(Array.from({ length: 20 }, () => search()));
    const slots = found.flatMap((f) => f.hits[0]?.slots[0] ?? []);
    expect(slots).toHaveLength(20);
    const holds = await Promise.all(slots.map((s, i) => holdSlot(booking, court, s.start, s.end, `https://issuer.test#person${i}`)));
    expect(holds.filter((h) => h.ok)).toHaveLength(1);
  });

  test("it offers the times the booking page offers", async () => {
    const { booking, calendars, create, search } = site();
    const court = await create("Court");
    must(await calendars.setListing(OWNER, court, COURT));
    const now = Date.now();
    const page = sliceIntoSlots((await openTime(booking, court, slotReadStart(now), now + 61 * DAY, null)).spans, HOUR, now).map((s) => s.start);
    const [hit] = (await search()).hits;
    expect(hit?.slots.map((s) => s.start)).toEqual(page.slice(0, hit?.slots.length));
    expect(new Date(page[0] ?? 0).getUTCMinutes()).toBe(0);
  });

  test("among 2,000 calendars it finds what asking every one of them finds", async () => {
    const dt = connect();
    const today = Math.floor(Date.now() / DAY) * DAY;
    const pick = <T>(from: readonly T[], i: number): T => {
      const item = from[i % from.length];
      if (item === undefined) throw new Error("nothing to pick from");
      return item;
    };
    // Spread by a fixed rule, not by chance, so that a failure can be run again.
    const planned = Array.from({ length: 2_000 }, (_, i) => ({
      kind: pick(KIND_NAMES, i * 7),
      lat: Number((50.94 + Math.sin(i * 12.9898) * 1.2).toFixed(3)),
      lon: Number((6.96 + Math.sin(i * 78.233) * 1.8).toFixed(3)),
      priceCents: pick([null, 500, 1_500, 4_000], i * 3),
      slotMinutes: pick([15, 30, 60, 90, 120], i),
      timezone: pick(["Europe/Berlin", "Europe/London", "America/New_York"], i),
      open: { start: today + ((i * 5) % 8) * DAY + ((i * 11) % 20) * HOUR, end: today + ((i * 5) % 8) * DAY + ((i * 11) % 20) * HOUR + (1 + (i % 6)) * HOUR },
    }));
    const places: ((typeof planned)[number] & { id: string })[] = [];
    for (let i = 0; i < planned.length; i += 200) {
      const made = await Promise.all(
        planned.slice(i, i + 200).map(async (p) => {
          const { id } = await dt.resources.create({ name: "Calendar" });
          await dt.rules.replaceOpenHours(id, [p.open]);
          return { ...p, id };
        })
      );
      places.push(...made);
    }
    const path = join(scratchDir, `many-${randomUUID()}.json`);
    writeFileSync(
      path,
      JSON.stringify({
        version: 1,
        records: places.map(({ id, kind, lat, lon, open: _open, ...rest }) => ({ ...rest, id, name: id, createdAt: 1, keyHash: "x", owner: OWNER, listing: { kind, place: "Somewhere", lat, lon } })),
      })
    );
    const registry: BookableRegistry = openBookableRegistry(path);

    const questions: Partial<SearchQuery>[] = [
      {},
      { km: 25, kind: "sport" },
      { km: 100, kind: "health/doctor", days: 3 },
      { km: 40, maxPriceCents: 1_000, from: "09:00", to: "18:00" },
      { km: 60, maxPriceCents: 0, kind: "food" },
      { km: 12, lat: 51.4, lon: 7.4 },
      { km: 100, kind: "room/studio", day: new Date(today + 2 * DAY).toISOString().slice(0, 10), days: 2, from: "18:00", to: "02:00" },
    ];
    const took: number[] = [];
    for (const question of questions) {
      const query = { ...HERE, ...question };
      const now = Date.now();
      const began = performance.now();
      const found = must(await searchCalendars({ dt, registry, now: () => now }, query));
      took.push(performance.now() - began);

      // The slow way: every calendar measured, and each one in reach asked for its free time alone.
      const inReach = places
        .map((p) => ({ ...p, km: kmBetween(query, p) }))
        .filter((p) => p.km <= query.km && (query.kind === null || kindMatches(p.kind, query.kind)))
        .filter((p) => query.maxPriceCents === null || (p.priceCents ?? 0) <= query.maxPriceCents)
        .sort((a, b) => a.km - b.km);
      const clock = (ms: number, timeZone: string) => {
        const parts = new Intl.DateTimeFormat("en-CA", { timeZone, dateStyle: "short", timeStyle: "short", hourCycle: "h23" }).formatToParts(ms);
        const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((x) => x.type === type)?.value ?? "";
        return { date: `${part("year")}-${part("month")}-${part("day")}`, minutes: Number(part("hour")) * 60 + Number(part("minute")) };
      };
      const minutesOf = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));
      const [from, to] = [minutesOf(query.from), minutesOf(query.to)];
      const free = await Promise.all(
        inReach.map(async (p) => {
          const spans = await dt.availability.get({ resourceId: p.id, start: slotReadStart(now), end: now + 20 * DAY });
          const firstDay = query.day ?? clock(now, p.timezone).date;
          const lastDay = new Date(Date.parse(firstDay) + (query.days - 1) * DAY).toISOString().slice(0, 10);
          return sliceIntoSlots(spans, p.slotMinutes * 60_000, now).filter((s) => {
            const at = clock(s.start, p.timezone);
            // Before the closing hour of a window that runs past midnight, a time belongs to the day before.
            const early = to < from && at.minutes < to;
            const day = early ? new Date(Date.parse(at.date) - DAY).toISOString().slice(0, 10) : at.date;
            const start = early ? at.minutes + 1_440 : at.minutes;
            return day >= firstDay && day <= lastDay && start >= from && start + p.slotMinutes <= (to < from ? to + 1_440 : to);
          });
        })
      );
      const expected = inReach.flatMap((p, i) => (free[i]?.length ? [{ id: p.id, first: free[i][0]?.start, total: free[i].length }] : []));
      expect(found.hits.map((h) => ({ id: h.id, first: h.slots[0]?.start, total: h.slots.length + h.moreSlots }))).toEqual(expected.slice(0, MAX_RESULTS));
    }
    console.log(`search among 2,000 calendars: ${took.map((ms) => `${ms.toFixed(1)} ms`).join(", ")}`);
    expect(Math.max(...took)).toBeLessThan(2_000);
  }, 120_000);
});
