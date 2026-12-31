/**
 * Live-server suite for what the form on /new offers to start from: every one of them, sent as it
 * stands, has to become a calendar that somebody can find, hold and book, and that only its owner can
 * see and change. Gated on DELTAT_INTEGRATION_PORT like the suites beside it.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { DeltaT } from "@open-deltat/client";
import { commitHold, holdSlot, openTime } from "../src/lib/bookable-service";
import { openBookingDetailsStore } from "../src/lib/booking-details";
import { toCreateInput } from "../src/lib/calendars-mcp";
import { openCancelling } from "../src/lib/cancelling";
import { createOnce } from "../src/lib/create-once";
import { noGuestMail } from "../src/lib/guest-mail";
import { createMeetingService } from "../src/lib/meeting-request-service";
import { openMeetingRequestStore } from "../src/lib/meeting-requests";
import { createMyCalendars, type MyCalendarsService } from "../src/lib/my-calendars";
import { timesIn } from "../src/lib/offered-times";
import { openOpenHolds } from "../src/lib/open-holds";
import { weekOf } from "../src/lib/own-hours";
import { getOwnedCalendar, saveAvailability } from "../src/lib/owned-calendar-service";
import { readListTimes, readPlaceDay } from "../src/lib/place-service";
import { isListed } from "../src/lib/place-times";
import { openBookableRegistry } from "../src/lib/public-bookables";
import { startingPoints } from "../src/lib/starting-points";
import { noPayments } from "../src/lib/__tests__/meeting-fixtures";

const PORT_ENV = process.env.DELTAT_INTEGRATION_PORT;
const enabled = PORT_ENV !== undefined && PORT_ENV !== "";
const scratchDir = enabled ? mkdtempSync(join(tmpdir(), "tap-starting-it-")) : "";

const OWNER = "https://issuer.test#owner";
const OTHER = "https://issuer.test#other";
const GUEST = "https://issuer.test#guest";
/** The examples with a plan are open every day. */
const TOMORROW = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
const NOT_YOURS = { ok: false, error: "You do not own this calendar." };

type Outcome<T> = { ok: true; value: T } | { ok: false; error: string };
function must<T>(outcome: Outcome<T>): T {
  if (!outcome.ok) throw new Error(`expected ok, got: ${outcome.error}`);
  return outcome.value;
}

function openSite() {
  const dt = new DeltaT({
    host: process.env.DELTAT_INTEGRATION_HOST ?? "127.0.0.1",
    port: Number(PORT_ENV),
    database: `starts${randomUUID().replaceAll("-", "")}`,
    password: process.env.DELTAT_INTEGRATION_PASSWORD ?? "deltat",
  });
  const file = (name: string) => join(scratchDir, `${name}-${randomUUID()}.json`);
  const registry = openBookableRegistry(file("registry"));
  const details = openBookingDetailsStore(file("details"));
  const cancelling = openCancelling(file("cancelling"), { dt });
  const [requests, openHolds] = [openMeetingRequestStore(file("requests")), openOpenHolds(file("holds"))];
  const meetings = createMeetingService({ dt, registry, store: requests, openHolds, details, notify: async () => {}, mail: noGuestMail });
  return {
    dt,
    registry,
    calendars: createMyCalendars({ dt, registry, payments: noPayments, cancelling, details, meetings, mail: noGuestMail, bookingBase: null, revokePasses: async () => ({ ok: true, value: 0 }) }),
    booking: { dt, registry, openHolds, requests, details, payments: noPayments, cancelling, mail: noGuestMail },
    mine: { dt, registry, details },
  };
}

describe.skipIf(!enabled)("the starting points on a live deltat", () => {
  const { dt, registry, calendars, booking, mine } = openSite();
  afterAll(async () => {
    await dt.close();
    rmSync(scratchDir, { recursive: true, force: true });
  });

  for (const { id, title, args } of startingPoints()) {
    test(`${title}, sent as it stands, can be found, held and booked, and is its owner's alone`, async () => {
      const made = must(await calendars.create(OWNER, toCreateInput({ ...args, name: args.name || "Mine" })));
      const record = registry.get(made.id);
      if (!record) throw new Error(`${id} is not in the registry`);

      // A table, seat or person where there are some, else the calendar itself.
      const seat = record.floor?.items[0]?.id ?? null;
      const bookable = seat ?? made.id;
      const free = async (): Promise<{ start: number; end: number }[]> => {
        const window = { start: Date.now(), end: Date.now() + 14 * 86_400_000 };
        if (seat !== null && isListed(record)) {
          const read = await readListTimes(booking, made.id, GUEST);
          return timesIn(read.free[seat] ?? [], { ...record, week: weekOf(record, seat) }, read.turnoverMinutes, window);
        }
        if (seat !== null) return (await readPlaceDay(booking, made.id, TOMORROW)).filter((time) => time.free.includes(seat));
        const { spans, turnoverMinutes } = await openTime(booking, made.id, window.start, window.end);
        return timesIn(spans, record, turnoverMinutes, window);
      };
      const [first] = await free();
      if (!first) throw new Error(`${id} has no free time`);
      const held = must(await holdSlot(booking, bookable, first.start, first.end, GUEST));
      must(await commitHold(booking, bookable, held.holdId, "Anna", null, GUEST));
      const seen = must(await getOwnedCalendar(mine, { id: made.id, owner: OWNER }));
      expect(seen.bookings.map((b) => b.start)).toEqual([first.start]);
      if (made.capacity === 1) expect((await free()).map((s) => s.start)).not.toContain(first.start);

      expect(must(await calendars.list(OTHER))).toEqual([]);
      expect(await calendars.update(OTHER, made.id, { name: "Taken over" })).toMatchObject(NOT_YOURS);
      expect(await calendars.delete(OTHER, made.id)).toMatchObject(NOT_YOURS);
      expect((await getOwnedCalendar(mine, { id: made.id, owner: OTHER })).ok).toBe(false);
      expect((await saveAvailability(mine, { id: made.id, owner: OTHER, week: record.week, slotMinutes: 30, priceCents: null })).ok).toBe(false);
      expect(registry.get(made.id)?.name).toBe(made.name);
    });
  }

  test("two presses at once make one calendar", async () => {
    const once = createOnce<Awaited<ReturnType<MyCalendarsService["create"]>>>();
    const input = toCreateInput({ name: "Pressed twice", timezone: "Europe/Berlin" });
    const press = () => once("one press", () => calendars.create(OWNER, input));
    const [a, b] = await Promise.all([press(), press()]);
    expect(must(a).id).toBe(must(b).id);
    expect(registry.listOwned(OWNER).filter((c) => c.name === "Pressed twice")).toHaveLength(1);
  });
});
