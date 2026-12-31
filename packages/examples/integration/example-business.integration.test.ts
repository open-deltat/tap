/**
 * Live-server suite for the made-up business a person opens from their dashboard: deltat has to take
 * all of it, whatever hour it is opened at, show it as it is described, and have nothing left once it
 * is removed. Gated on DELTAT_INTEGRATION_PORT like the suites beside it.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { DeltaT } from "@open-deltat/client";
import { dateRangeInZone } from "../src/examples/builder/schedule";
import { commitHold, holdSlot } from "../src/lib/bookable-service";
import { openBookingDetailsStore } from "../src/lib/booking-details";
import { openCancelling } from "../src/lib/cancelling";
import { AWAY, CLOSED_EVENING, EXAMPLE_CALENDARS, EXAMPLE_DAYS, LARGE_PARTY } from "../src/lib/example-business";
import { createExamples, exampleAway, exampleTime } from "../src/lib/example-service";
import { noGuestMail } from "../src/lib/guest-mail";
import { createStillTaken } from "../src/lib/import/still-taken";
import { createMeetingService } from "../src/lib/meeting-request-service";
import { openMeetingRequestStore } from "../src/lib/meeting-requests";
import { createMyCalendars } from "../src/lib/my-calendars";
import { offeredTimes } from "../src/lib/offered-times";
import { openOpenHolds } from "../src/lib/open-holds";
import { weekOf } from "../src/lib/own-hours";
import { getOwnedCalendar } from "../src/lib/owned-calendar-service";
import { readListTimes, readPlaceDay } from "../src/lib/place-service";
import { itemsOf } from "../src/lib/people-list";
import { openBookableRegistry, resourceIdsOf, type BookableRecord } from "../src/lib/public-bookables";
import { noPayments } from "../src/lib/__tests__/meeting-fixtures";

const PORT_ENV = process.env.DELTAT_INTEGRATION_PORT;
const enabled = PORT_ENV !== undefined && PORT_ENV !== "";
const scratchDir = enabled ? mkdtempSync(join(tmpdir(), "tap-example-it-")) : "";

const DAY = 86_400_000;
const OTHER = "https://issuer.test#other";
const person = () => `https://issuer.test#${randomUUID()}`;

type Outcome<T> = { ok: true; value: T } | { ok: false; error: string };
function must<T>(outcome: Outcome<T>): T {
  if (!outcome.ok) throw new Error(`expected ok, got: ${outcome.error}`);
  return outcome.value;
}
function the<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("expected something");
  return value;
}

const opened: DeltaT[] = [];
function openSite(now: () => number = Date.now) {
  const dt = new DeltaT({
    host: process.env.DELTAT_INTEGRATION_HOST ?? "127.0.0.1",
    port: Number(PORT_ENV),
    database: `example${randomUUID().replaceAll("-", "")}`,
    password: process.env.DELTAT_INTEGRATION_PASSWORD ?? "deltat",
  });
  opened.push(dt);
  const file = (name: string) => join(scratchDir, `${name}-${randomUUID()}.json`);
  const registry = openBookableRegistry(file("registry"));
  const details = openBookingDetailsStore(file("details"), { now });
  const stillTaken = createStillTaken({ dt, details, registry, now });
  const cancelling = openCancelling(file("cancelling"), { dt, details, stillTaken });
  const requests = openMeetingRequestStore(file("requests"), { now });
  const openHolds = openOpenHolds(file("holds"));
  const meetings = createMeetingService({ dt, registry, store: requests, openHolds, details, notify: async () => {}, mail: noGuestMail, now });
  const calendars = createMyCalendars({ dt, registry, payments: noPayments, cancelling, stillTaken, details, meetings, mail: noGuestMail, bookingBase: null, revokePasses: async () => ({ ok: true, value: 0 }), now });
  const booking = { dt, registry, openHolds, requests, details, payments: noPayments, cancelling, mail: noGuestMail };
  const examples = createExamples({ dt, registry, details, calendars, meetings, now });
  const calendar = async (owner: string, name: string) => {
    const record: BookableRecord = the(registry.listOwned(owner).find((r) => r.name === name));
    return { record, ...must(await getOwnedCalendar({ dt, registry, details, now }, { id: record.id, owner })) };
  };
  return { dt, registry, details, meetings, booking, calendars, examples, calendar };
}

afterAll(async () => {
  await Promise.all(opened.map((dt) => dt.close()));
  if (enabled) rmSync(scratchDir, { recursive: true, force: true });
});

describe.skipIf(!enabled)("the made-up business on a live deltat", () => {
  // Some of today is over, or none of it, or all. Not before the real clock, by which deltat lets holds run out.
  const midnight = Date.parse(new Date().toISOString().slice(0, 10)) + DAY;
  for (const [what, now] of [["now", Date.now()], ["just after midnight", midnight + 15 * 60_000], ["just before midnight", midnight + DAY - 15 * 60_000]] as const) {
    test(`opened ${what}, everything it describes is there, at times people can pick`, async () => {
      const s = openSite(() => now);
      const owner = person();
      must(await s.examples.open(owner, "UTC"));
      for (const { args, bookings, requests, closed } of EXAMPLE_CALENDARS) {
        const { record, ...seen } = await s.calendar(owner, args.name);
        const approved = requests.filter((r) => r.approved).length;
        // Nobody is booked on a day off, so what is closed on some days has fewer than are written down.
        const described = bookings.reduce((n, b) => n + (b.tables?.length ?? 1), 0) + approved;
        if (Object.keys(args.weekly_hours ?? {}).length === 7) expect(seen.bookings).toHaveLength(described);
        else expect(seen.bookings.length).toBeGreaterThan(described / 5);
        expect(seen.closed).toHaveLength(closed.reduce((n, c) => n + (c.tables?.length ?? 1), 0));
        expect(must(s.meetings.forOwner({ calendarId: record.id, owner }))).toHaveLength(requests.length);

        const { fromDate, toDate } = dateRangeInZone(now, record.timezone, EXAMPLE_DAYS - 1);
        const turnoverMinutes = record.floor?.turnoverMinutes ?? 0;
        const offered = (id: string) => offeredTimes({ ...record, week: weekOf(record, id), turnoverMinutes, fromDay: fromDate, toDay: toDate }).map((t) => t.start);
        expect(seen.bookings.filter((b) => !offered(b.resourceId).includes(b.start))).toEqual([]);
      }
    });
  }

  test("a large party has its tables together, the broken table is on no time, and the closed evening offers none", async () => {
    const s = openSite();
    const owner = person();
    const { id } = must(await s.examples.open(owner, "Europe/Berlin"));
    const { record, bookings, closed } = await s.calendar(owner, "Bella Cucina");
    expect(record.id).toBe(id);
    expect(bookings.some((b) => b.alongWith.length > 0)).toBe(true);
    const day = (n: number) => dateRangeInZone(Date.now(), record.timezone, n).toDate;
    const broken = the(record.floor?.items.find((i) => i.name === "D1")).id;
    expect((await readPlaceDay(s.booking, id, day(1))).flatMap((t) => t.free)).not.toContain(broken);
    expect(await readPlaceDay(s.booking, id, day(1))).toHaveLength(3);
    // Where the dashboard points to: the party is on that time, and nobody new can come on the other.
    const [party, closedEvening] = [the(exampleTime(record, LARGE_PARTY)), the(exampleTime(record, CLOSED_EVENING))];
    const joined = the(record.floor?.items.find((i) => i.name === LARGE_PARTY.table)).id;
    expect(bookings.some((b) => b.start === party && b.resourceId === joined && b.alongWith.length > 0)).toBe(true);
    expect(closed.some((c) => c.resourceId === id && c.start <= closedEvening && closedEvening < c.end)).toBe(true);
    // Its own account has one booking there, to see and cancel under Your bookings.
    expect((await s.details.forAccount(owner)).map((d) => d.name)).toEqual(["You"]);
  });

  test("the doctor who is away has no time on that day and keeps who was booked, and the others are there", async () => {
    const s = openSite();
    const owner = person();
    must(await s.examples.open(owner, "Europe/Berlin"));
    const { record, bookings } = await s.calendar(owner, "Old Town Practice");
    const away = the(record.floor && itemsOf(record.floor).find((i) => i.name === AWAY.name)).id;
    const first = the(exampleAway(record, AWAY));
    const dayOf = (at: number) => dateRangeInZone(at, record.timezone, 0).toDate;
    expect(bookings.some((b) => b.resourceId === away && dayOf(b.start) === dayOf(first))).toBe(true);
    const { free } = await readListTimes(s.booking, record.id, owner);
    const freeOn = (id: string) => new Set((free[id] ?? []).map((t) => dayOf(t.start)));
    expect(freeOn(away).has(dayOf(first))).toBe(false);
    expect(freeOn(away).size).toBeGreaterThan(20);
    for (const { id } of record.floor?.items ?? []) expect(freeOn(id).size).toBeGreaterThan(10);
  });

  test("seven is full, and most of the afternoon is free", async () => {
    const s = openSite();
    const { id } = must(await s.examples.open(person(), "Europe/Berlin"));
    const day = dateRangeInZone(Date.now(), "Europe/Berlin", 2).toDate;
    const clock = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Berlin" });
    const times = await readPlaceDay(s.booking, id, day);
    const freeAt = (at: string) => times.find((t) => clock.format(t.start) === at)?.free ?? [];
    expect(freeAt("19:00")).toEqual([]);
    expect(freeAt("15:00").length).toBeGreaterThan(15);
  });

  test("its owner can book on it like a guest and answer a request, and nobody else can do anything with it", async () => {
    const s = openSite();
    const owner = person();
    const { id } = must(await s.examples.open(owner, "UTC"));
    const time = the((await readPlaceDay(s.booking, id, new Date(Date.now() + DAY).toISOString().slice(0, 10)))[0]);
    const table = the(time.free[0]);
    expect((await holdSlot(s.booking, table, time.start, time.end, OTHER)).ok).toBe(false);
    expect((await holdSlot(s.booking, table, time.start, time.end, null)).ok).toBe(false);
    const held = must(await holdSlot(s.booking, table, time.start, time.end, owner));
    must(await commitHold(s.booking, table, held.holdId, "Me", "me@example.com", owner));

    const { record } = await s.calendar(owner, "Private dining");
    const waiting = must(s.meetings.forOwner({ calendarId: record.id, owner })).filter((r) => r.decision.status === "pending");
    const [one, other] = waiting.filter((r) => waiting.some((o) => o.id !== r.id && o.start === r.start));
    must(await s.meetings.approve({ requestId: the(one).id, owner }));
    // Both asked for the same evening, so the second one hears that it is taken.
    expect((await s.meetings.approve({ requestId: the(other).id, owner })).ok).toBe(false);
  });

  test("once removed, nothing of it is left, whatever was done on it", async () => {
    const s = openSite();
    const [owner, neighbour] = [person(), person()];
    const own = must(await s.calendars.create(owner, { name: "Mine", timezone: "UTC" }));
    must(await s.examples.open(owner, "UTC"));
    must(await s.examples.open(neighbour, "UTC"));
    const records = s.registry.listOwned(owner).filter((r) => r.example);
    const ids = records.flatMap(resourceIdsOf);
    must(await s.examples.remove(owner));
    expect(s.registry.listOwned(owner).map((r) => r.id)).toEqual([own.id]);
    expect((await Promise.all(ids.map((id) => s.dt.resources.find(id)))).filter((r) => r !== null)).toEqual([]);
    expect(await s.details.forCalendars(ids)).toEqual([]);
    expect(await s.details.forAccount(owner)).toEqual([]);
    expect(s.registry.listOwned(neighbour)).toHaveLength(EXAMPLE_CALENDARS.length);
  });
});
