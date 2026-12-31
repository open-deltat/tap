/**
 * Live-server suite for calendars with several people or rooms, each with hours of its own: a day at a
 * practice, a hairdresser's or a garage, told as stories with how they have to end.
 *
 * It drives the functions the booking page, the dashboard and the hosted MCP call. Gated on
 * DELTAT_INTEGRATION_PORT like the suites beside it:
 *   DELTAT_INTEGRATION_PORT=5445 DELTAT_INTEGRATION_PASSWORD=verify \
 *     bun test packages/examples/integration/people-and-rooms.integration.test.ts
 */
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { DeltaT } from "@open-deltat/client";
import type { WeekHours } from "../src/examples/builder/schedule";
import { holdWhoIsFree } from "../src/lib/anyone-free";
import { commitHold, releaseHold } from "../src/lib/bookable-service";
import { openBookingDetailsStore } from "../src/lib/booking-details";
import { openCancelling } from "../src/lib/cancelling";
import { noGuestMail, type GuestMail } from "../src/lib/guest-mail";
import { createStillTaken } from "../src/lib/import/still-taken";
import { openMeetingRequestStore } from "../src/lib/meeting-requests";
import { createMyCalendars, type CreateCalendarInput } from "../src/lib/my-calendars";
import { openOpenHolds } from "../src/lib/open-holds";
import { rollOpenHours, saveAvailability } from "../src/lib/owned-calendar-service";
import { isList, type ListChange, type ListedItem } from "../src/lib/people-list";
import { readPlaceDay } from "../src/lib/place-service";
import { openBookableRegistry } from "../src/lib/public-bookables";
import type { Slot } from "../src/lib/slots";
import { noPayments } from "../src/lib/__tests__/meeting-fixtures";

const PORT_ENV = process.env.DELTAT_INTEGRATION_PORT;
const enabled = PORT_ENV !== undefined && PORT_ENV !== "";
const scratchDir = enabled ? mkdtempSync(join(tmpdir(), "tap-people-it-")) : "";

const DAY = 86_400_000;
const OWNER = "https://issuer.test#owner";
const BERLIN = "Europe/Berlin";
const [SUN, MON, TUE, WED, THU, FRI, SAT] = [0, 1, 2, 3, 4, 5, 6];

const today = (now = Date.now()): string => new Intl.DateTimeFormat("en-CA", { timeZone: BERLIN }).format(now);
const plusDays = (day: string, days: number): string => new Date(Date.parse(day) + days * DAY).toISOString().slice(0, 10);
/** The first such weekday from two days ahead on, so no test runs into midnight. */
const next = (dow: number): string => the([2, 3, 4, 5, 6, 7, 8].map((n) => plusDays(today(), n)).find((day) => new Date(day).getUTCDay() === dow), "a weekday");
const clock = (ms: number): string => new Intl.DateTimeFormat("en-GB", { timeZone: BERLIN, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(ms);
const on = (days: readonly number[], ...blocks: readonly (readonly [string, string])[]): WeekHours =>
  Object.fromEntries(days.map((dow) => [dow, blocks.map(([start, end]) => ({ start, end }))]));

type Outcome<T> = { ok: true; value: T } | { ok: false; error: string };
function must<T>(outcome: Outcome<T>): T {
  if (!outcome.ok) throw new Error(`expected ok, got: ${outcome.error}`);
  return outcome.value;
}
function the<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) throw new Error(`expected ${what}`);
  return value;
}
const refusal = (outcome: Outcome<unknown>): string | null => (outcome.ok ? null : outcome.error);
/** A new account each time, because one account can hold only two times. */
const somebody = () => `https://issuer.test#${randomUUID()}`;

const open: { clients: DeltaT[] } = { clients: [] };
afterEach(async () => {
  await Promise.all(open.clients.splice(0).map((dt) => dt.close()));
});
afterAll(() => {
  if (enabled) rmSync(scratchDir, { recursive: true, force: true });
});

/** A site of its own on a fresh tenant, with what a practice's owner and its guests do on it. */
function site({ now = Date.now, wrap = (dt: DeltaT) => dt }: { now?: () => number; wrap?: (dt: DeltaT) => DeltaT } = {}) {
  const real = new DeltaT({
    host: process.env.DELTAT_INTEGRATION_HOST ?? "127.0.0.1",
    port: Number(PORT_ENV),
    database: `people${randomUUID().replaceAll("-", "")}`,
    password: process.env.DELTAT_INTEGRATION_PASSWORD ?? "deltat",
  });
  open.clients.push(real);
  const dt = wrap(real);
  const file = (name: string) => join(scratchDir, `${name}-${randomUUID()}.json`);
  const registryFile = file("registry");
  const registry = openBookableRegistry(registryFile);
  const details = openBookingDetailsStore(file("details"));
  const openHolds = openOpenHolds(file("holds"), { now });
  const requests = openMeetingRequestStore(file("requests"), { now });
  const stillTaken = createStillTaken({ dt, details, registry, now });
  const cancelling = openCancelling(file("cancelling"), { dt, details, stillTaken });
  const told: string[] = [];
  const mail: GuestMail = {
    ...noGuestMail,
    on: true,
    begin: (note) => {
      if (note.kind === "cancelled" && note.guest) told.push(`${note.guest.email} ${note.what}`);
      return { willSend: true, done: () => {} };
    },
  };
  const booking = { dt, registry, openHolds, requests, details, payments: noPayments, cancelling, mail, now };
  const calendars = createMyCalendars({
    dt, registry, payments: noPayments, cancelling, stillTaken, details, mail, bookingBase: null, now,
    meetings: { bookingCancelled: () => {}, forgetCalendar: () => {} },
    revokePasses: async () => ({ ok: true, value: 0 }),
  });

  const practice = async (people: ListChange["add"], input: Partial<CreateCalendarInput> = {}) => {
    const { id } = must(await calendars.create(OWNER, { name: "Practice", timezone: BERLIN, slotMinutes: 60, week: on([MON, TUE, WED, THU, FRI], ["09:00", "12:00"]), people, ...input }));
    const list = (): readonly ListedItem[] => {
      const floor = registry.get(id)?.floor ?? null;
      return isList(floor) ? floor.items : [];
    };
    const idOf = (name: string) => the(list().find((i) => i.name === name), name).id;
    const day = (date: string) => readPlaceDay({ dt, registry, now }, id, date, null);
    /** Who is shown as free on a day: "Ada 09:00". */
    const shown = async (date: string, ...only: readonly string[]) => {
      const names = new Map(list().map((i) => [i.id, i.name]));
      return (await day(date)).flatMap((t) => t.free.map((one) => `${names.get(one)} ${clock(t.start)}`)).filter((s) => only.length === 0 || only.some((n) => s.startsWith(`${n} `)));
    };
    const timeAt = async (date: string, time: string): Promise<Slot> => the((await day(date)).find((t) => clock(t.start) === time), `${time} on offer`);
    /** By name, or "anyone". Says with whom it is, or why it is not. */
    const book = async (who: string, time: Slot, email: string | null = null): Promise<Outcome<{ with: string; bookingId: string }>> => {
      const account = somebody();
      const held = await holdWhoIsFree(booking, [who === "anyone" ? id : idOf(who)], time, account);
      if (!held.ok) return held;
      const one = the(held.value.ids[0], "somebody");
      const booked = await commitHold(booking, one, held.value.holdId, "Guest", email, account);
      return booked.ok ? { ok: true, value: { with: the(list().find((i) => i.id === one), "a name").name, bookingId: booked.value.bookingId } } : booked;
    };
    /** Everything shown as free can be held, and nothing else on this day can. */
    const disagreements = async (date: string, times: readonly Slot[]): Promise<string[]> => {
      const free = new Map((await day(date)).map((t) => [t.start, t.free]));
      const found: string[] = [];
      for (const time of times) {
        for (const { id: one, name } of list()) {
          const held = await holdWhoIsFree(booking, [one], time, somebody());
          if (held.ok) await releaseHold(booking, one, held.value.holdId);
          if (held.ok !== (free.get(time.start)?.includes(one) ?? false)) found.push(`${name} at ${clock(time.start)}: ${held.ok ? "held, not shown" : `shown, but ${held.error}`}`);
        }
      }
      return found;
    };
    const change = (what: ListChange) => calendars.changePeople(OWNER, id, what);
    const close = (date: string, ...names: readonly string[]) => calendars.close(OWNER, id, { tables: names.length > 0 ? [...names] : null, fromDay: date, toDay: date, hours: null });
    return { id, list, idOf, day, shown, timeAt, book, disagreements, change, close };
  };
  return { dt, registry, registryFile, booking, calendars, details, told, practice };
}

const hours = (date: string, from: number, to: number): Slot[] => {
  const midnight = Date.parse(`${date}T00:00:00Z`);
  // On the hour in Berlin, whatever its offset: the full hours of UTC around that day, filtered by its clock.
  return Array.from({ length: 30 }, (_, i) => midnight + (i - 3) * 3_600_000)
    .filter((ms) => today(ms) === date && Number(clock(ms).slice(0, 2)) >= from && Number(clock(ms).slice(0, 2)) < to)
    .map((start) => ({ start, end: start + 3_600_000 }));
};

describe.skipIf(!enabled)("several people or rooms on one calendar", () => {
  test("three people with different days on one page, one of them booked by name, one as anyone", async () => {
    const { practice } = site();
    const p = await practice([{ name: "Ada", week: on([MON, TUE], ["09:00", "11:00"]) }, { name: "Ben", week: on([MON], ["10:00", "12:00"]) }, { name: "Room 1" }]);
    expect(await p.shown(next(MON))).toEqual(["Ada 09:00", "Room 1 09:00", "Ada 10:00", "Ben 10:00", "Room 1 10:00", "Ben 11:00", "Room 1 11:00"]);
    expect(await p.shown(next(TUE))).toEqual(["Ada 09:00", "Room 1 09:00", "Ada 10:00", "Room 1 10:00", "Room 1 11:00"]);
    expect(await p.shown(next(WED), "Ada", "Ben")).toEqual([]);
    expect(await p.disagreements(next(MON), hours(next(MON), 7, 14))).toEqual([]);

    const ten = await p.timeAt(next(MON), "10:00");
    expect(must(await p.book("Ben", ten)).with).toBe("Ben");
    const others = [must(await p.book("anyone", ten)).with, must(await p.book("anyone", ten)).with];
    expect(others.toSorted()).toEqual(["Ada", "Room 1"]);
    expect(refusal(await p.book("anyone", ten))).toBe("Nobody is free then any more. Pick another time.");
  });

  test("a calendar without own hours for anybody is stored and read back as it was", async () => {
    const { practice, registryFile } = site();
    const p = await practice([{ name: "Lift 1" }, { name: "Lift 2", priceCents: 2_000 }]);
    const again = openBookableRegistry(registryFile).get(p.id);
    expect(again?.floor).toEqual({ kind: "list", turnoverMinutes: 0, revision: 1, items: [
      { id: p.idOf("Lift 1"), name: "Lift 1", people: 1, priceCents: null, week: null },
      { id: p.idOf("Lift 2"), name: "Lift 2", people: 1, priceCents: 2_000, week: null },
    ] });
    // Nobody asked for the dearer one.
    expect(must(await p.book("anyone", await p.timeAt(next(MON), "09:00"))).with).toBe("Lift 1");
  });

  test("a calendar that is closed all week can be saved, and whoever has hours of their own stays open", async () => {
    const { practice, booking } = site();
    const p = await practice([{ name: "Ada", week: on([MON], ["09:00", "11:00"]) }, { name: "Ben" }]);
    must(await saveAvailability(booking, { id: p.id, owner: OWNER, week: {}, slotMinutes: 60, priceCents: null }));
    expect(await p.shown(next(MON))).toEqual(["Ada 09:00", "Ada 10:00"]);
    expect(await p.disagreements(next(MON), hours(next(MON), 8, 13))).toEqual([]);
  });

  test("somebody whose next day is further ahead than people can book cannot be booked on the days before it", async () => {
    const { practice } = site();
    const [tomorrow, later] = [plusDays(today(), 1), plusDays(today(), 5)];
    const p = await practice([{ name: "Ada", week: on([new Date(later).getUTCDay()], ["09:00", "11:00"]) }, { name: "Ben" }], { week: on([SUN, MON, TUE, WED, THU, FRI, SAT], ["09:00", "11:00"]), rules: { ahead: { kind: "days", days: 3 } } });
    expect(await p.shown(tomorrow)).toEqual(["Ben 09:00", "Ben 10:00"]);
    expect(await p.disagreements(tomorrow, hours(tomorrow, 8, 12))).toEqual([]);
  });

  test("anyone goes to whoever has the fewest bookings that day", async () => {
    const { practice } = site();
    const p = await practice([{ name: "Ada" }, { name: "Ben" }]);
    const [nine, ten, eleven] = await Promise.all(["09:00", "10:00", "11:00"].map((t) => p.timeAt(next(MON), t)));
    must(await p.book("Ada", the(nine, "nine")));
    expect(must(await p.book("anyone", the(ten, "ten"))).with).toBe("Ben");
    must(await p.book("Ben", the(nine, "nine")));
    expect(must(await p.book("anyone", the(eleven, "eleven"))).with).toBe("Ada");
  });
});

describe.skipIf(!enabled)("stories from a practice", () => {
  test("somebody is ill today: only they close, their guests stay until the owner cancels, and each is told once", async () => {
    const { practice, calendars, told } = site();
    const day = next(MON);
    const p = await practice([{ name: "Ada", week: on([MON], ["09:00", "12:00"]) }, { name: "Ben" }]);
    const mine = [must(await p.book("Ada", await p.timeAt(day, "09:00"), "one@guest.test")), must(await p.book("Ada", await p.timeAt(day, "10:00"), "two@guest.test"))];

    const closed = must(await p.close(day, "Ada"));
    expect(closed.stillBooked).toBe(2);
    expect(await p.shown(day)).toEqual(["Ben 09:00", "Ben 10:00", "Ben 11:00"]);
    const eleven = await p.timeAt(day, "11:00");
    expect(refusal(await p.book("Ada", eleven))).not.toBeNull();
    expect(must(await p.book("anyone", eleven)).with).toBe("Ben");
    expect(refusal(await p.book("anyone", eleven))).toBe("Nobody is free then any more. Pick another time.");

    const listed = () => calendars.bookings(OWNER, { calendarId: p.id, fromDay: day, toDay: day, limit: 100 }).then((b) => must(b).bookings.map((x) => x.what));
    expect(await listed()).toHaveLength(3);
    expect(told).toEqual([]);
    for (const { bookingId } of mine) must(await calendars.cancelBooking(OWNER, p.id, bookingId));
    expect(told.map((t) => t.split(" ")[0])).toEqual(["one@guest.test", "two@guest.test"]);
    expect(await listed()).toHaveLength(1);
    // Cancelling them does not open the day again.
    expect(await p.shown(day, "Ada")).toEqual([]);
  });

  test("somebody adds a Saturday on which everybody else is off: one save, and nobody else opens", async () => {
    const { practice } = site();
    const p = await practice([{ name: "Ada" }, { name: "Ben" }]);
    expect(await p.shown(next(SAT))).toEqual([]);
    must(await p.change({ change: [{ who: "Ada", week: on([MON, SAT], ["10:00", "12:00"]) }] }));
    expect(await p.shown(next(SAT))).toEqual(["Ada 10:00", "Ada 11:00"]);
    expect(await p.disagreements(next(SAT), hours(next(SAT), 8, 14))).toEqual([]);
    expect(await p.shown(next(MON))).toEqual(["Ben 09:00", "Ada 10:00", "Ben 10:00", "Ada 11:00", "Ben 11:00"]);
    // And back to the calendar's hours.
    must(await p.change({ change: [{ who: "Ada", week: null }] }));
    expect(await p.shown(next(SAT))).toEqual([]);
    expect(await p.shown(next(MON), "Ada")).toEqual(["Ada 09:00", "Ada 10:00", "Ada 11:00"]);
    expect(await p.disagreements(next(MON), hours(next(MON), 8, 14))).toEqual([]);
  });

  test("the calendar opens shorter while somebody's own hours reach further: what is shown is what can be held", async () => {
    const { practice, calendars } = site();
    const day = next(MON);
    const p = await practice([{ name: "Ada", week: on([MON], ["09:00", "14:00"]) }, { name: "Ben" }]);
    must(await p.book("Ben", await p.timeAt(day, "11:00")));
    must(await calendars.update(OWNER, p.id, { week: on([MON], ["09:00", "10:00"]) }));
    expect(await p.shown(day)).toEqual(["Ada 09:00", "Ben 09:00", "Ada 10:00", "Ada 11:00", "Ada 12:00", "Ada 13:00"]);
    expect(await p.disagreements(day, hours(day, 8, 15))).toEqual([]);
    const { bookings } = must(await calendars.bookings(OWNER, { calendarId: p.id, fromDay: day, toDay: day, limit: 10 }));
    expect(bookings.map((b) => clock(b.start))).toEqual(["11:00"]);
  });

  test("the whole practice closes for a holiday: nobody can be booked, and afterwards everybody again", async () => {
    const { practice, calendars } = site();
    const day = next(MON);
    const p = await practice([{ name: "Ada", week: on([MON, SAT], ["07:00", "10:00"]) }, { name: "Ben" }]);
    const before = await p.shown(day);
    const { closed } = must(await p.close(day));
    expect(await p.shown(day)).toEqual([]);
    expect(await p.disagreements(day, hours(day, 6, 13))).toEqual([]);
    // Hours saved while it is closed, and the daily roll, change nothing about the closed day.
    must(await p.change({ change: [{ who: "Ada", week: on([MON, SAT], ["08:00", "10:00"]) }] }));
    expect(await p.shown(day)).toEqual([]);
    must(await calendars.openAgain(OWNER, p.id, the(closed[0], "a closing").id));
    expect(await p.shown(day)).toEqual(before.filter((s) => s !== "Ada 07:00"));
    expect(await p.disagreements(day, hours(day, 6, 13))).toEqual([]);
  });

  test("somebody leaves for good and another starts on the same days: no booking is lost without a word", async () => {
    const { practice, calendars, told } = site();
    const day = next(MON);
    const days = on([MON], ["09:00", "11:00"]);
    const p = await practice([{ name: "Ada", week: days }, { name: "Ben" }]);
    const { bookingId } = must(await p.book("Ada", await p.timeAt(day, "09:00"), "one@guest.test"));
    const both: ListChange = { remove: ["Ada"], add: [{ name: "Cleo", week: days }] };
    expect(refusal(await p.change(both))).toContain("Ada has bookings that are still to come, so nothing was changed");
    expect(p.list().map((i) => i.name)).toEqual(["Ada", "Ben"]);
    must(await calendars.cancelBooking(OWNER, p.id, bookingId));
    must(await p.change(both));
    expect(told).toHaveLength(1);
    expect(await p.shown(day)).toEqual(["Ben 09:00", "Cleo 09:00", "Ben 10:00", "Cleo 10:00", "Ben 11:00"]);
  });

  test("two at the front desk save different people's hours at once: both count", async () => {
    const { practice, calendars } = site();
    const p = await practice([{ name: "Ada" }, { name: "Ben" }, { name: "Cleo" }]);
    const saved = await Promise.all([
      p.change({ change: [{ who: "Ada", week: on([TUE], ["09:00", "10:00"]) }] }),
      p.change({ change: [{ who: "Ben", week: on([TUE], ["10:00", "11:00"]) }] }),
      p.change({ add: [{ name: "Dan", week: on([TUE], ["13:00", "14:00"]) }] }),
      calendars.update(OWNER, p.id, { week: on([TUE], ["11:00", "12:00"]) }),
    ]);
    expect(saved.map(refusal)).toEqual([null, null, null, null]);
    expect(await p.shown(next(TUE))).toEqual(["Ada 09:00", "Ben 10:00", "Cleo 11:00", "Dan 13:00"]);
    expect(await p.disagreements(next(TUE), hours(next(TUE), 8, 15))).toEqual([]);
  });

  test("forty want the last time as anyone and ten one person by name: three bookings, nobody twice", async () => {
    const { dt, practice } = site();
    const p = await practice([{ name: "Ada", week: on([MON], ["09:00", "10:00"]) }, { name: "Ben" }, { name: "Cleo" }]);
    const last = await p.timeAt(next(MON), "09:00");
    const asked = await Promise.all(Array.from({ length: 50 }, (_, i) => p.book(i % 5 === 0 ? "Ada" : "anyone", last)));
    const got = asked.flatMap((a) => (a.ok ? [a.value.with] : []));
    expect(got.toSorted()).toEqual(["Ada", "Ben", "Cleo"]);
    const booked = await dt.bookings.getMany(p.list().map((i) => i.id), last);
    expect(Object.values(booked).map((b) => b.length)).toEqual([1, 1, 1]);
  });

  test("as many as there are people ask for anyone at once: all of them get somebody", async () => {
    const { practice } = site();
    const p = await practice(Array.from({ length: 12 }, (_, i) => ({ name: `Court ${i + 1}` })));
    const nine = await p.timeAt(next(MON), "09:00");
    const got = await Promise.all(Array.from({ length: 12 }, () => p.book("anyone", nine)));
    expect(new Set(got.map((g) => must(g).with)).size).toBe(12);
  });

  test("somebody else is quicker with the first in line: the guest gets the next one and notices nothing", async () => {
    const rival: { before: (() => Promise<unknown>) | null } = { before: null };
    const wrap = (dt: DeltaT): DeltaT => {
      const holds = new Proxy(dt.holds, {
        get(target, key) {
          const method: unknown = Reflect.get(target, key);
          if (key !== "placeMany" || typeof method !== "function") return method;
          return async (...args: unknown[]) => {
            const { before } = rival;
            rival.before = null;
            await before?.();
            return Reflect.apply(method, target, args);
          };
        },
      });
      return new Proxy(dt, { get: (target, key) => (key === "holds" ? holds : Reflect.get(target, key)) });
    };
    const { practice } = site({ wrap });
    // Ada is cheaper, so she is always the first in line.
    const p = await practice([{ name: "Ben", priceCents: 2_000 }, { name: "Ada", priceCents: 1_000 }]);
    const nine = await p.timeAt(next(MON), "09:00");
    rival.before = async () => must(await p.book("Ada", nine));
    expect(must(await p.book("anyone", nine)).with).toBe("Ben");
  });

  test("a lunch break and a split day: nothing is offered in the gap or across it", async () => {
    const { practice } = site();
    const p = await practice([{ name: "Ada", week: on([MON], ["09:00", "12:00"], ["13:00", "15:00"]) }, { name: "Ben", week: on([MON], ["07:30", "09:30"], ["16:30", "18:30"]) }], { slotMinutes: 60 });
    expect(await p.shown(next(MON))).toEqual(["Ben 07:30", "Ben 08:30", "Ada 09:00", "Ada 10:00", "Ada 11:00", "Ada 13:00", "Ada 14:00", "Ben 16:30", "Ben 17:30"]);
    expect(await p.disagreements(next(MON), hours(next(MON), 6, 20))).toEqual([]);
  });

  for (const [month, slots] of [[2, 7], [9, 9]] as const) {
    test(`a night shift over the clock change in ${month === 2 ? "March: seven" : "October: nine"} hours, all of which can be booked`, async () => {
      const { practice } = site();
      const year = new Date().getUTCFullYear();
      const lastSunday = (y: number) => the(Array.from({ length: 7 }, (_, i) => new Date(Date.UTC(y, month, 31 - i))).find((d) => d.getUTCDay() === 0), "a Sunday").toISOString().slice(0, 10);
      const sunday = the([year, year + 1].map(lastSunday).find((d) => d > plusDays(today(), 2)), "a clock change");
      const saturday = plusDays(sunday, -1);
      const night = { ...on([SAT], ["22:00", "24:00"]), ...on([SUN], ["00:00", "06:00"]) };
      const p = await practice([{ name: "Nora", week: night }, { name: "Dan", week: on([SAT], ["10:00", "12:00"]) }], { week: on([SAT], ["10:00", "11:00"]), rules: { ahead: { kind: "days", days: 365 } } });
      // A time is listed on the day it begins, so the night is on two pages.
      const times = [...(await p.day(saturday)), ...(await p.day(sunday))].filter((t) => t.free.includes(p.idOf("Nora")));
      expect(times).toHaveLength(slots);
      expect(clock(the(times[0], "a first").start)).toBe("22:00");
      expect(clock(the(times.at(-1), "a last").end)).toBe("06:00");
      expect(await p.shown(saturday, "Dan")).toEqual(["Dan 10:00", "Dan 11:00"]);
      const booked = await Promise.all(times.map((t) => p.book("anyone", t)));
      expect(booked.map((b) => must(b).with)).toEqual(times.map(() => "Nora"));
      expect([...(await p.shown(saturday, "Nora")), ...(await p.shown(sunday))]).toEqual([]);
      // The whole of her Saturday is the whole night.
      expect(must(await p.close(saturday, "Nora")).stillBooked).toBe(slots);
    });
  }

  test("after the daily roll everybody still has their own times", async () => {
    const time = { now: Date.now() - 61 * DAY };
    const { dt, registry, practice } = site({ now: () => time.now });
    const p = await practice([{ name: "Ada", week: on([MON, SAT], ["10:00", "12:00"]) }, { name: "Ben" }]);
    time.now = Date.now();
    expect(await p.shown(next(MON))).toEqual([]);
    expect(await rollOpenHours({ dt, registry, now: () => time.now })).toEqual({ rolled: [p.id], failed: [] });
    expect(await p.shown(next(MON))).toEqual(["Ben 09:00", "Ada 10:00", "Ben 10:00", "Ada 11:00", "Ben 11:00"]);
    expect(await p.shown(next(SAT))).toEqual(["Ada 10:00", "Ada 11:00"]);
    expect(await p.disagreements(next(SAT), hours(next(SAT), 8, 14))).toEqual([]);
  });

  test("the daily roll goes on while the practice is closed, and while somebody is booked", async () => {
    const { dt, registry, practice } = site();
    const p = await practice([{ name: "Ada", week: on([MON, TUE], ["08:00", "10:00"]) }, { name: "Ben" }]);
    must(await p.book("Ada", await p.timeAt(next(TUE), "08:00")));
    must(await p.close(next(MON)));
    must(await p.close(next(WED), "Ben"));
    expect((await rollOpenHours({ dt, registry, now: Date.now })).failed).toEqual([]);
    expect(await p.shown(next(MON))).toEqual([]);
    expect(await p.shown(next(TUE), "Ada")).toEqual(["Ada 09:00"]);
    expect(await p.shown(next(WED))).toEqual([]);
  });

  test("somebody is renamed: the booking stays with them, under the new name", async () => {
    const { practice, calendars } = site();
    const day = next(MON);
    const p = await practice([{ name: "Ada" }, { name: "Ben" }]);
    const before = p.idOf("Ada");
    must(await p.book("Ada", await p.timeAt(day, "09:00")));
    must(await p.change({ change: [{ who: "Ada", name: "Ada King" }] }));
    expect(p.idOf("Ada King")).toBe(before);
    const { bookings } = must(await calendars.bookings(OWNER, { calendarId: p.id, fromDay: day, toDay: day, limit: 10 }));
    expect(bookings.map((b) => b.what)).toEqual(["Practice, Ada King"]);
    expect(await p.shown(day, "Ada King")).toEqual(["Ada King 10:00", "Ada King 11:00"]);
  });

  test("twelve people are made and changed in seconds, also on a deltat that writes every opening to disk", async () => {
    const { dt, registry, practice } = site();
    const from = performance.now();
    const twoShifts = on([MON, TUE, WED, THU, FRI], ["08:00", "12:00"], ["13:00", "17:00"]);
    // One with own hours makes everybody's hours their own in deltat, so this is the dearest change there is.
    const p = await practice(Array.from({ length: 12 }, (_, i) => ({ name: `Room ${i + 1}`, week: i === 0 ? on([SAT], ["08:00", "12:00"]) : null })), { week: twoShifts });
    const made = performance.now();
    must(await saveAvailability({ dt, registry }, { id: p.id, owner: OWNER, week: on([MON, TUE, WED, THU, FRI], ["08:30", "12:30"], ["13:30", "17:30"]), slotMinutes: 60, priceCents: null }));
    const changed = performance.now();
    console.log(`twelve people: made in ${Math.round(made - from)} ms, everybody's hours changed in ${Math.round(changed - made)} ms`);
    expect(await p.shown(next(SAT))).toHaveLength(4);
    expect(changed - from).toBeLessThan(60_000);
  }, 90_000);
});
