/**
 * Live-server suite for public calendars against a real deltat: creating one through the one create
 * path (`lib/my-calendars`, what the hosted MCP's create_calendar runs), then booking it through
 * `lib/bookable-service`, and the manage links of bookables the retired anonymous form made.
 *
 * The unit tests cover the pure layers (keys, registry, sanitizing, rate limits). Everything those
 * cannot reach is here: that a weekly schedule becomes real rules, that availability slices into
 * bookable slots, that a second hold on a held span loses, and that a commit removes the slot.
 *
 * It drives the same functions the server actions call rather than re-implementing their steps, so
 * the suite cannot quietly drift away from what the site actually does. The actions themselves are
 * a thin rate-limiting shell over these, and `next/headers` keeps them out of a plain test process.
 *
 * Gated on DELTAT_INTEGRATION_PORT; without it every test skips so the plain `bun test` unit run
 * stays server-free.
 *
 * Run locally:
 *   DELTAT_INTEGRATION_PORT=5445 DELTAT_INTEGRATION_PASSWORD=verify \
 *     bun test packages/examples/integration/
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { DeltaT } from "@open-deltat/client";
import { openBookableRegistry } from "../src/lib/public-bookables";
import {
  commitHold,
  deleteBookable,
  holdSlot,
  listBookings,
  openTime,
  releaseHold,
  renameBookable,
  type HoldDeps,
} from "../src/lib/bookable-service";
import { openOpenHolds } from "../src/lib/open-holds";
import { createMyCalendars } from "../src/lib/my-calendars";
import { isOpaqueRef, openBookingDetailsStore, type BookingDetailsStore } from "../src/lib/booking-details";
import { openCancelling } from "../src/lib/cancelling";
import { cancelMyBooking, listMyBookings, type MyBookingsDeps } from "../src/lib/my-bookings";
import { noGuestNotes, type GuestNotes } from "../src/lib/guest-mail";
import { deleteOwnedCalendar } from "../src/lib/owned-calendar-service";
import type { OwnerNotice } from "../src/lib/notify";
import type { WeekHours } from "../src/examples/builder/schedule";
import { noPayments } from "../src/lib/__tests__/meeting-fixtures";

const PORT_ENV = process.env.DELTAT_INTEGRATION_PORT;
const enabled = PORT_ENV !== undefined && PORT_ENV !== "";

const DAY_MS = 86_400_000;

// A fresh tenant per run (database = tenant in deltat) and a throwaway registry file, so a run
// never sees another run's bookables.
const scratchDir = enabled ? mkdtempSync(join(tmpdir(), "tap-public-it-")) : "";
const newOpenHolds = () => openOpenHolds(join(scratchDir, `open-holds-${randomUUID()}.json`));

type Deps = HoldDeps & { details: BookingDetailsStore; payments: typeof noPayments; mail: GuestNotes };

const deps: Deps | null = enabled
  ? {
      mail: noGuestNotes,
      payments: noPayments,
      details: openBookingDetailsStore(join(scratchDir, "details.json")),
      openHolds: newOpenHolds(),
      dt: new DeltaT({
        host: process.env.DELTAT_INTEGRATION_HOST ?? "127.0.0.1",
        port: Number(PORT_ENV),
        // deltat strips non-alphanumerics when it sanitizes a tenant name, so the dashes go.
        database: `pub${randomUUID().replace(/-/g, "")}`,
        password: process.env.DELTAT_INTEGRATION_PASSWORD ?? "deltat",
      }),
      registry: openBookableRegistry(join(scratchDir, "registry.json")),
    }
  : null;

function d(): Deps {
  if (deps === null) throw new Error("integration deps used while the suite is disabled");
  return deps;
}

// Each test starts with nothing held, so the limit counts within a test and not across them.
beforeEach(() => {
  if (deps) deps.openHolds = newOpenHolds();
});

/** Weekdays 09:00 to 17:00, the shape the create form's default produces. */
const WEEKDAYS_9_TO_5: WeekHours = {
  0: [],
  1: [{ start: "09:00", end: "17:00" }],
  2: [{ start: "09:00", end: "17:00" }],
  3: [{ start: "09:00", end: "17:00" }],
  4: [{ start: "09:00", end: "17:00" }],
  5: [{ start: "09:00", end: "17:00" }],
  6: [],
};

const OWNER = "https://issuer.test#owner";
const ANNA = "https://issuer.test#anna";
const BEN = "https://issuer.test#ben";

/** The one create path: what the hosted MCP's create_calendar runs. No passes exist in this suite. */
const calendars = () => createMyCalendars({ ...d(), bookingBase: null, revokePasses: async () => ({ ok: true, value: 0 }) });

async function makeBookable(name = "Dentist chair", slotMinutes = 30) {
  const created = await calendars().create(OWNER, { name, slotMinutes, timezone: "Europe/Berlin", week: WEEKDAYS_9_TO_5 });
  if (!created.ok) throw new Error(`setup failed to create a calendar: ${created.error}`);
  return created.value;
}

/**
 * A bookable as the retired anonymous form made it: a resource registered with a manage key and no
 * owner. Records like this still exist on the live site, and their manage links must keep working.
 */
async function legacyBookable(name: string) {
  const resource = await d().dt.resources.create({ name });
  const { manageKey } = d().registry.register({ id: resource.id, name, slotMinutes: 30, timezone: "Europe/Berlin" });
  return { id: resource.id, manageKey };
}

const listSlots = async (...asked: Parameters<typeof openTime>) => (await openTime(...asked)).spans;

/** The first `count` free half hours that are still ahead of us. */
async function futureSlots(id: string, count: number) {
  const now = Date.now();
  const spans = await listSlots(d(), id, now + DAY_MS, now + 30 * DAY_MS);
  const half = 30 * 60_000;
  return spans
    .flatMap((s) => Array.from({ length: Math.floor((s.end - s.start) / half) }, (_, i) => ({ start: s.start + i * half, end: s.start + (i + 1) * half })))
    .slice(0, count);
}

/**
 * The first whole slot that is still ahead of us.
 *
 * Today's open hours have usually already passed, and availability correctly returns nothing for
 * them, so a naive "first open day" makes this suite fail every afternoon.
 */
async function firstFutureSlot(id: string, slotMinutes: number) {
  const slotMs = slotMinutes * 60_000;
  const now = Date.now();
  for (let dayOffset = 0; dayOffset < 10; dayOffset++) {
    const dayStart = new Date(now + dayOffset * DAY_MS).setHours(0, 0, 0, 0);
    const spans = await listSlots(d(), id, dayStart, dayStart + DAY_MS);
    for (const span of spans) {
      for (let start = span.start; start + slotMs <= span.end; start += slotMs) {
        if (start > now) return { start, end: start + slotMs, dayStart };
      }
    }
  }
  throw new Error("no future slot inside 10 days of open hours");
}

afterAll(async () => {
  if (deps === null) return;
  await deps.dt.close();
  rmSync(scratchDir, { recursive: true, force: true });
});

if (!enabled) {
  console.log("integration: DELTAT_INTEGRATION_PORT not set; skipping the public-bookables suite");
}

describe.skipIf(!enabled)("creating a bookable", () => {
  test("a weekly schedule becomes concrete rules across the horizon", async () => {
    const { id } = await makeBookable();
    const rules = await d().dt.rules.get(id);
    // 60 days of weekdays is roughly 43 blocks. Pinning a floor rather than an exact count keeps
    // this from failing purely because the run started on a different weekday.
    expect(rules.length).toBeGreaterThan(35);
    expect(rules.every((r) => !r.blocking)).toBe(true);
  });

  test("availability slices into whole bookable slots", async () => {
    const { id } = await makeBookable("Slot shape", 30);
    const { dayStart } = await firstFutureSlot(id, 30);
    const spans = await listSlots(d(), id, dayStart, dayStart + DAY_MS);
    const total = spans.reduce((sum, s) => sum + (s.end - s.start), 0);
    // A full open day is eight hours, which is sixteen 30-minute slots.
    expect(total).toBe(8 * 3_600_000);
  });

  test("the name reaches deltat, not just the registry", async () => {
    const { id, name } = await makeBookable("Named in both places");
    const resources = await d().dt.resources.get();
    expect(resources.find((r) => r.id === id)?.name).toBe(name);
  });

  test("a rejected input creates nothing", async () => {
    const before = (await d().dt.resources.get()).length;
    const result = await calendars().create(OWNER, { name: "   ", slotMinutes: 30, timezone: "Europe/Berlin", week: WEEKDAYS_9_TO_5 });
    expect(result.ok).toBe(false);
    expect((await d().dt.resources.get()).length).toBe(before);
  });

  test("an unknown time zone is refused before anything is written", async () => {
    const before = (await d().dt.resources.get()).length;
    const result = await calendars().create(OWNER, { name: "Bad zone", slotMinutes: 30, timezone: "Mars/Olympus_Mons", week: WEEKDAYS_9_TO_5 });
    expect(result.ok).toBe(false);
    expect((await d().dt.resources.get()).length).toBe(before);
  });

  test("capacity and turnover reach deltat, and two places at the same time can both be booked", async () => {
    const created = await calendars().create(OWNER, { name: "Two chairs", slotMinutes: 30, timezone: "Europe/Berlin", week: WEEKDAYS_9_TO_5, capacity: 2, bufferMinutes: 15 });
    if (!created.ok) throw new Error(created.error);
    const { id } = created.value;
    expect(await d().dt.resources.find(id)).toMatchObject({ capacity: 2, bufferAfter: 15 * 60_000 });

    const slot = await firstFutureSlot(id, 30);
    const hold = (account: string) => holdSlot(d(), id, slot.start, slot.end, account);
    expect((await hold(ANNA)).ok).toBe(true);
    expect((await hold(ANNA)).ok).toBe(true);
    expect((await hold(BEN)).ok).toBe(false); // the third place does not exist
  });
});

describe.skipIf(!enabled)("holding and booking", () => {
  test("a second hold on a held span is refused", async () => {
    // The invariant the whole product rests on, exercised through the same path the site uses.
    const { id } = await makeBookable("Race target");
    const slot = await firstFutureSlot(id, 30);

    const first = await holdSlot(d(), id, slot.start, slot.end, ANNA);
    expect(first.ok).toBe(true);

    const second = await holdSlot(d(), id, slot.start, slot.end, BEN);
    expect(second.ok).toBe(false);
  });

  test("a released hold frees the span again", async () => {
    const { id } = await makeBookable("Release path");
    const slot = await firstFutureSlot(id, 30);

    const held = await holdSlot(d(), id, slot.start, slot.end, ANNA);
    if (!held.ok) throw new Error(held.error);
    await releaseHold(d(), id, held.value.holdId);

    const again = await holdSlot(d(), id, slot.start, slot.end, ANNA);
    expect(again.ok).toBe(true);
  });

  test("committing a hold books the slot and takes it out of availability", async () => {
    const { id } = await makeBookable("Commit path");
    const slot = await firstFutureSlot(id, 30);

    const held = await holdSlot(d(), id, slot.start, slot.end, ANNA);
    if (!held.ok) throw new Error(held.error);

    const committed = await commitHold(d(), id, held.value.holdId, "Simon", "simon@example.com", ANNA);
    if (!committed.ok) throw new Error(committed.error);

    const after = await listSlots(d(), id, slot.dayStart, slot.dayStart + DAY_MS);
    expect(after.some((s) => s.start <= slot.start && s.end >= slot.end)).toBe(false);

    // The kernel booking holds time and an opaque label; the person is in booking-details.
    const booked = await d().dt.bookings.get(id, { start: slot.dayStart, end: slot.dayStart + DAY_MS });
    expect(booked).toHaveLength(1);
    expect(isOpaqueRef(booked[0].label ?? "")).toBe(true);
    expect(JSON.stringify(booked)).not.toContain("Simon");
    expect(JSON.stringify(booked)).not.toContain("simon@example.com");
    expect(await d().details.get(committed.value.bookingId)).toMatchObject({ name: "Simon", email: "simon@example.com" });
  });

  test("the booker's name is sanitized before the owner reads it", async () => {
    // A newline in a stranger's name must not survive as a newline in what the owner sees.
    const { id } = await makeBookable("Sanitized name");
    const slot = await firstFutureSlot(id, 30);

    const held = await holdSlot(d(), id, slot.start, slot.end, ANNA);
    if (!held.ok) throw new Error(held.error);
    const committed = await commitHold(d(), id, held.value.holdId, "Line\nBreak", null, ANNA);
    if (!committed.ok) throw new Error(committed.error);
    expect((await d().details.get(committed.value.bookingId))?.name).toBe("Line Break");
  });

  test("an empty booker name is refused and the hold survives for a retry", async () => {
    const { id } = await makeBookable("Nameless");
    const slot = await firstFutureSlot(id, 30);

    const held = await holdSlot(d(), id, slot.start, slot.end, ANNA);
    if (!held.ok) throw new Error(held.error);

    expect((await commitHold(d(), id, held.value.holdId, "   ", null, ANNA)).ok).toBe(false);
    expect((await commitHold(d(), id, held.value.holdId, "Second try", null, ANNA)).ok).toBe(true);
  });

  test("one account trying to hoard ends with two holds in deltat, and everyone else can still book", async () => {
    const { id } = await makeBookable("Hoarded court");
    const slots = await futureSlots(id, 100);
    const greedy = "https://issuer.test#greedy";
    const taken = await Promise.all(slots.map((s) => holdSlot(d(), id, s.start, s.end, greedy)));
    const stolen = taken.flatMap((t) => (t.ok ? [t.value.holdId] : []));
    expect(stolen).toHaveLength(2);
    // Counted in deltat, not in our own record of it.
    expect((await d().dt.holds.get(id)).map((h) => h.id).sort()).toEqual([...stolen].sort());

    // Knowing a hold's id is not enough to book it.
    const theft = await Promise.all(stolen.map((holdId) => commitHold(d(), id, holdId, "Ben", null, BEN)));
    expect(theft.some((t) => t.ok)).toBe(false);

    const booked = await Promise.all(
      slots.map(async (s, i) => {
        const account = `https://issuer.test#honest${i}`;
        const held = await holdSlot(d(), id, s.start, s.end, account);
        return held.ok && (await commitHold(d(), id, held.value.holdId, "Honest", null, account)).ok;
      })
    );
    expect(booked.filter(Boolean)).toHaveLength(98);
    const details = await d().details.forCalendar(id);
    expect(new Set(details.map((b) => b.account)).size).toBe(98);
  });
});

describe.skipIf(!enabled)("a person's own bookings", () => {
  // Accounts of their own, because this suite's other tests book as ANNA and BEN in the same tenant.
  const CARLA = "https://issuer.test#carla";
  const DORA = "https://issuer.test#dora";

  function mine() {
    const notices: OwnerNotice[] = [];
    const deps: MyBookingsDeps = {
      ...d(),
      cancelling: openCancelling(join(scratchDir, `cancelling-${randomUUID()}.json`), d()),
      meetings: { bookingCancelled: () => {} },
      notify: async (n) => {
        notices.push(n);
      },
      now: Date.now,
    };
    return { deps, notices };
  }

  async function book(calendarId: string, slot: { start: number; end: number }, account: string) {
    const held = await holdSlot(d(), calendarId, slot.start, slot.end, account);
    if (!held.ok) throw new Error(held.error);
    const booked = await commitHold(d(), calendarId, held.value.holdId, "Someone", null, account);
    if (!booked.ok) throw new Error(booked.error);
    return booked.value.bookingId;
  }

  test("they see theirs across calendars; nobody else can cancel them, however often they try; and a cancelled time is free again", async () => {
    const { deps, notices } = mine();
    const [court, desk] = [await makeBookable("Court"), await makeBookable("Desk")];
    const [first, second] = await futureSlots(court.id, 2);
    const onDesk = await book(desk.id, second, CARLA);
    const onCourt = await book(court.id, first, CARLA);
    const doras = await book(court.id, second, DORA);

    const list = await listMyBookings(deps, CARLA);
    if (!list.ok) throw new Error(list.error);
    expect(list.value.map((b) => [b.id, b.calendarName])).toEqual([
      [onCourt, "Court"],
      [onDesk, "Desk"],
    ]);

    // Knowing the ids is not enough, and neither is owning the calendar.
    const attacks = [DORA, OWNER].flatMap((account) => Array.from({ length: 50 }, () => [onCourt, onDesk].map((id) => cancelMyBooking(deps, account, id))).flat());
    expect((await Promise.all(attacks)).some((a) => a.ok)).toBe(false);
    expect((await d().dt.bookings.get(court.id)).map((b) => b.id).sort()).toEqual([onCourt, doras].sort());
    expect(notices).toEqual([]);

    // The same cancel twenty times at once cancels one booking and tells the owner once.
    const cancels = await Promise.all(Array.from({ length: 20 }, () => cancelMyBooking(deps, CARLA, onCourt)));
    expect(cancels.some((c) => c.ok)).toBe(true);
    expect(notices.map((n) => n.kind)).toEqual(["booking_cancelled"]);
    expect((await d().dt.bookings.get(court.id)).map((b) => b.id)).toEqual([doras]);
    expect(await d().details.get(onCourt)).toBeUndefined();

    // Free for anyone, and the new booking is out of the first person's reach.
    const rebooked = await book(court.id, first, DORA);
    expect((await cancelMyBooking(deps, CARLA, rebooked)).ok).toBe(false);
    expect((await cancelMyBooking(deps, CARLA, onCourt)).ok).toBe(false);
    expect((await d().dt.bookings.get(court.id)).map((b) => b.id).sort()).toEqual([doras, rebooked].sort());
  });

  test("a deleted calendar takes its bookings off the list", async () => {
    const { deps } = mine();
    const { id } = await makeBookable("Closing down");
    const [slot] = await futureSlots(id, 1);
    const account = "https://issuer.test#emil";
    await book(id, slot, account);
    expect(await deleteOwnedCalendar(d(), { id, owner: OWNER })).toMatchObject({ ok: true });
    expect(await listMyBookings(deps, account)).toEqual({ ok: true, value: [] });
  });
});

describe.skipIf(!enabled)("ownership over the wire, for bookables the old anonymous form made", () => {
  test("their manage link still reads their bookings", async () => {
    const { id, manageKey } = await legacyBookable("Old form");
    const window = { start: Date.now(), end: Date.now() + DAY_MS };
    expect(await listBookings(d(), id, manageKey, window)).toEqual({ ok: true, value: [] });
    expect((await listBookings(d(), id, "not-the-key", window)).ok).toBe(false);
  });

  test("renaming with the key updates both the registry and deltat", async () => {
    const { id, manageKey } = await legacyBookable("Before");
    const renamed = await renameBookable(d(), id, manageKey, "After");
    expect(renamed.ok).toBe(true);

    const resources = await d().dt.resources.get();
    expect(resources.find((r) => r.id === id)?.name).toBe("After");
  });

  test("a wrong key changes nothing, in the registry or in deltat", async () => {
    const { id } = await legacyBookable("Untouchable");

    expect((await renameBookable(d(), id, "not-the-key", "Hijacked")).ok).toBe(false);
    expect((await deleteBookable(d(), id, "not-the-key")).ok).toBe(false);

    const resources = await d().dt.resources.get();
    expect(resources.find((r) => r.id === id)?.name).toBe("Untouchable");
  });

  test("one bookable's key does not open another over the wire", async () => {
    const mine = await legacyBookable("Mine");
    const theirs = await legacyBookable("Theirs");

    expect((await deleteBookable(d(), theirs.id, mine.manageKey)).ok).toBe(false);
    expect((await d().dt.resources.get()).some((r) => r.id === theirs.id)).toBe(true);
  });

  test("deleting removes the resource from deltat and the entry from the registry", async () => {
    const { id, manageKey } = await legacyBookable("Doomed");
    expect((await deleteBookable(d(), id, manageKey)).ok).toBe(true);

    expect((await d().dt.resources.get()).some((r) => r.id === id)).toBe(false);
    expect(d().registry.get(id)).toBeUndefined();
    // And the booking surface closes with it, rather than serving a resource nobody owns.
    expect(await listSlots(d(), id, Date.now(), Date.now() + DAY_MS)).toEqual([]);
  });

  test("an unregistered id is never served, even if it exists in the tenant", async () => {
    // Someone who learns a raw deltat id must not be able to drive the public surface with it.
    const orphan = await d().dt.resources.create({ name: "Not published" });
    expect(await listSlots(d(), orphan.id, Date.now(), Date.now() + DAY_MS)).toEqual([]);
    expect((await holdSlot(d(), orphan.id, Date.now() + DAY_MS, Date.now() + DAY_MS + 1_800_000, ANNA)).ok).toBe(
      false
    );
    await d().dt.resources.delete(orphan.id);
  });
});
