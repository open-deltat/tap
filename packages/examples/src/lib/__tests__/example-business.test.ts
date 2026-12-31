import { describe, expect, test } from "bun:test";
import { closedTimes } from "../closed-times";
import { AWAY, EXAMPLE_CALENDARS, EXAMPLE_DAYS } from "../example-business";
import { MAX_EXAMPLES, createExamples } from "../example-service";
import { offeredTimes } from "../offered-times";
import { weekOf } from "../own-hours";
import { isListed } from "../place-times";
import { isHiddenFrom } from "../bookable-service";
import { MAX_ROWS } from "../booking-details";
import { aboutCalendars, openGuestMail } from "../guest-mail";
import { MAX_CALENDARS_PER_OWNER, calendarsLeft } from "../my-calendars";
import { exceptExamples, type OwnerNotice } from "../notify";
import { listOwnerBookings } from "../owner-bookings";
import { setOwnedCalendarListing } from "../owned-calendar-service";
import { resourceIdsOf, type BookableRecord } from "../public-bookables";
import { textOnDisk } from "./database-fixtures";
import { ANNA, BEN, tmpPath } from "./meeting-fixtures";
import { setupPasses } from "./pass-fixtures";
import { setupPurchases } from "./purchase-fixtures";

// The rules for the made-up business a person can look around in: what it must never do.

const BERLIN = "Europe/Berlin";
const DAY = 86_400_000;
const LISTING = { kind: "food/restaurant-table", place: "Cologne", lat: 50.94, lon: 6.96, website: "" };

function must<T>(outcome: { ok: true; value: T } | { ok: false; error: string }): T {
  if (!outcome.ok) throw new Error(`expected ok, got: ${outcome.error}`);
  return outcome.value;
}

function setup() {
  const site = setupPasses();
  const examples = createExamples({ ...site, meetings: site.service, now: () => site.clock.now });
  const of = (owner: string): BookableRecord[] => site.registry.listOwned(owner).filter((r) => r.example);
  const opened = async (owner = ANNA) => {
    const { id } = must(await examples.open(owner, BERLIN));
    return { id, records: of(owner), ids: of(owner).flatMap(resourceIdsOf) };
  };
  const trace = () => ({ resources: site.state.resources.size, calendars: site.registry.count(), requests: site.requests.count() });
  return { ...site, examples, of, opened, trace };
}

describe("one example for each person", () => {
  test("opened twice, or by two presses at once, it is made once, and everybody has their own", async () => {
    const { examples, of } = setup();
    const [one, two] = await Promise.all([examples.open(ANNA, BERLIN), examples.open(ANNA, BERLIN)]);
    expect(must(one).id).toBe(must(two).id);
    expect(must(await examples.open(ANNA, BERLIN)).id).toBe(must(one).id);
    expect(of(ANNA)).toHaveLength(EXAMPLE_CALENDARS.length);
    const ben = must(await examples.open(BEN, BERLIN));
    expect(ben.id).not.toBe(must(one).id);
    expect(of(ANNA)).toHaveLength(EXAMPLE_CALENDARS.length);
  });

  test("nobody but its owner gets to see it, its tables included", async () => {
    const { registry, opened, service, clock } = setup();
    const { records, ids } = await opened();
    for (const record of ids.map((id) => registry.get(id))) {
      expect(record && isHiddenFrom(registry, record, null)).toBe(true);
      expect(record && isHiddenFrom(registry, record, BEN)).toBe(true);
      expect(record && isHiddenFrom(registry, record, ANNA)).toBe(false);
    }
    const asking = records.find((r) => r.bookingMode === "request");
    const window = { calendarId: asking?.id ?? "", start: clock.now, end: clock.now + DAY };
    expect((await service.freeTimes({ ...window, account: BEN })).ok).toBe(false);
    expect((await service.freeTimes({ ...window, account: ANNA })).ok).toBe(true);
  });

  test("nobody else is let onto it with a booking pass", async () => {
    const { opened, passes, clock } = setup();
    const { records } = await opened();
    for (const { id } of records) expect(passes.create({ owner: ANNA, calendarId: id, from: clock.now, to: clock.now + DAY }).ok).toBe(false);
  });

  test("a time zone this site does not know still opens one", async () => {
    const { examples } = setup();
    expect((await examples.open(ANNA, "Mars/Olympus")).ok).toBe(true);
  });
});

describe("it stays out of everything real", () => {
  test("it cannot be listed, and a listing in the file is not read", async () => {
    const { registry, opened } = setup();
    const { records } = await opened();
    for (const { id } of records) {
      expect(setOwnedCalendarListing({ registry }, { id, owner: ANNA, listing: LISTING }).ok).toBe(false);
      registry.updateOwned(id, ANNA, { listing: { ...LISTING, website: undefined } as never });
      expect(registry.get(id)?.listing).toBeNull();
    }
    expect(registry.listedNear(LISTING, 50)).toEqual([]);
  });

  test("it takes no place from the person's own calendars, tables or limits", async () => {
    const { registry, calendars, opened } = setup();
    await opened();
    expect(calendarsLeft(registry, ANNA)).toBe(MAX_CALENDARS_PER_OWNER);
    expect(registry.floorItems(ANNA).owned).toBe(0);
    for (let i = 0; i < MAX_CALENDARS_PER_OWNER; i += 1) must(await calendars.create(ANNA, { name: `Mine ${i}`, timezone: BERLIN }));
    expect((await calendars.create(ANNA, { name: "One more", timezone: BERLIN })).ok).toBe(false);
  });

  test("somebody with every calendar they can have still gets to look at it", async () => {
    const { examples, calendars } = setup();
    for (let i = 0; i < MAX_CALENDARS_PER_OWNER; i += 1) must(await calendars.create(ANNA, { name: `Mine ${i}`, timezone: BERLIN }));
    expect((await examples.open(ANNA, BERLIN)).ok).toBe(true);
  });

  test("made-up guests are not among the person's bookings, unless they ask for that calendar", async () => {
    const { opened, clock, ...site } = setup();
    const { id } = await opened();
    const today = new Date(clock.now).toISOString().slice(0, 10);
    const query = { fromDay: today, toDay: today, limit: 100 };
    expect(must(await listOwnerBookings(site, ANNA, query)).total).toBe(0);
    expect(must(await listOwnerBookings(site, ANNA, { ...query, calendarId: id })).total).toBeGreaterThan(0);
  });

  test("no email to anybody, whatever address is typed, and the page says so before", async () => {
    const { registry, opened, dt } = setup();
    const { id } = await opened();
    const sent: unknown[] = [];
    const mail = openGuestMail(tmpPath(`mail_${crypto.randomUUID()}`), { dt, site: "https://tap.test", server: { from: "a@tap.test", send: async (m) => (sent.push(m), "sent") } });
    const about = aboutCalendars(registry, [id]);
    const note = { kind: "booked", label: "ref_1", start: Date.now(), end: Date.now() + DAY, ...about } as const;
    const step = mail.begin({ ...note, guest: { email: "guest@example.com", account: ANNA, refunded: false }, owner: { owner: ANNA, guestName: "G", guestEmail: null } });
    expect(step.willSend).toBe(false);
    step.done();
    await mail.run();
    expect(sent).toEqual([]);
    expect(mail.reach(about, null)).toEqual({ kind: "only", email: null });
  });

  test("nor a word to the site's own channel", async () => {
    const { registry, opened } = setup();
    const { id } = await opened();
    const told: OwnerNotice[] = [];
    const notify = exceptExamples(registry, async (n) => void told.push(n));
    await notify({ kind: "booking_cancelled", calendarId: id, bookingId: "b", text: "example" });
    await notify({ kind: "booking_cancelled", calendarId: "cal1", bookingId: "b", text: "real" });
    expect(told.map((n) => n.text)).toEqual(["real"]);
  });

  test("no money, also for somebody who takes cards on their own calendars", async () => {
    const { registry, server } = setupPurchases();
    const { payments } = server();
    const priced = { name: "Class", slotMinutes: 60, timezone: BERLIN, owner: BEN, priceCents: 4_500 };
    registry.register({ id: "made-up", ...priced, example: true });
    registry.register({ id: "real", ...priced });
    expect(payments.takesPayment("real")).toBe(true);
    expect(payments.takesPayment("made-up")).toBe(false);
  });

  test("its guests are made up: no address anywhere", async () => {
    const { opened, details, requests } = setup();
    const { ids } = await opened();
    const rows = await details.forCalendars(ids);
    expect(rows.length).toBeGreaterThan(20);
    expect(rows.flatMap((r) => r.email ?? [])).toEqual([]);
    expect(ids.flatMap((id) => requests.listForCalendar(id)).flatMap((r) => r.contact.email ?? [])).toEqual([]);
  });
});

describe("the practice", () => {
  /** The same on whichever day of the week it is opened: Monday to Sunday. */
  test.each([0, 1, 2, 3, 4, 5, 6])("opened on weekday %i, everybody has bookings at work only, and the one who is away is away on a day at work", async (later) => {
    const site = setup();
    const { clock, dt, registry } = site;
    clock.now += later * DAY;
    const { records } = await site.opened();
    const practice = records.find(isListed);
    if (!practice) throw new Error("There is no practice.");
    const day = (inDays: number) => new Date(clock.now + inDays * DAY).toISOString().slice(0, 10);
    const timesOf = (id: string, inDays: number, days = 1) =>
      offeredTimes({ ...practice, week: weekOf(practice, id), turnoverMinutes: practice.floor.turnoverMinutes, fromDay: day(inDays), toDay: day(inDays + days - 1) }).map((t) => t.start);
    for (const { id } of practice.floor.items) {
      const booked = (await dt.bookings.get(id)).map((b) => b.start);
      expect(booked.length).toBeGreaterThan(2);
      expect(booked.filter((start) => !timesOf(id, 0, EXAMPLE_DAYS).includes(start))).toEqual([]);
    }
    const away = practice.floor.items.find((i) => i.name === AWAY.name)?.id ?? "";
    const first = [1, 2, 3, 4, 5, 6, 7].map((n) => timesOf(away, n)).find((times) => times.length > 0)?.[0] ?? 0;
    const closed = await closedTimes(dt, practice, clock.now);
    expect(closed.map((c) => [c.resourceId, c.start <= first && first < c.end])).toEqual([[away, true]]);
    expect(registry.get(practice.id)?.floor).toEqual(practice.floor);
  });
});

test("the class asks its guests something, shows what they answered, and lets them cancel until the day before", async () => {
  const { opened, details } = setup();
  const { records } = await opened();
  const asking = records.filter((r) => r.rules.questions.length > 0);
  expect(asking.map((r) => [r.name, r.rules.cancel])).toEqual([["Pasta class", { kind: "until", hours: 24 }]]);
  const [question] = asking[0]?.rules.questions ?? [];
  const rows = await details.forCalendars(asking.map((r) => r.id));
  const answered = rows.filter((r) => (r.answers ?? []).length > 0);
  expect(answered.length).toBeGreaterThan(7);
  expect(answered.length).toBeLessThan(rows.length);
  expect(new Set(answered.flatMap((r) => (r.answers ?? []).map((a) => a.question)))).toEqual(new Set([question?.label]));
});

describe("it goes without a trace", () => {
  test("removed at once with everything on it, and can be opened again", async () => {
    const { examples, opened, trace, details, state, paths } = setup();
    const before = trace();
    const { ids } = await opened();
    expect(trace()).not.toEqual(before);
    expect((await examples.remove(ANNA)).ok).toBe(true);
    expect(trace()).toEqual(before);
    expect(await details.forCalendars(ids)).toEqual([]);
    expect(ids.filter((id) => state.resources.has(id))).toEqual([]);
    const left = Object.values(paths).map(textOnDisk).join();
    expect(ids.filter((id) => left.includes(id))).toEqual([]);
    expect((await examples.open(ANNA, BERLIN)).ok).toBe(true);
  });

  test("one of its calendars deleted by itself, by an agent too, takes its made-up guests along", async () => {
    const { opened, calendars, details, requests } = setup();
    const { records } = await opened();
    for (const record of records) {
      expect((await calendars.delete(ANNA, record.id)).ok).toBe(true);
      expect(await details.forCalendars(resourceIdsOf(record))).toEqual([]);
      expect(requests.listForCalendar(record.id)).toEqual([]);
    }
  });

  test("the person's own calendars stay, and so does everybody else's example", async () => {
    const { examples, calendars, registry, opened, of } = setup();
    const own = must(await calendars.create(ANNA, { name: "Mine", timezone: BERLIN }));
    await opened(ANNA);
    await opened(BEN);
    must(await examples.remove(ANNA));
    expect(registry.listOwned(ANNA).map((r) => r.id)).toEqual([own.id]);
    expect(of(BEN)).toHaveLength(EXAMPLE_CALENDARS.length);
  });

  test("one that could not be made whole is not left behind", async () => {
    const { examples, trace, state } = setup();
    const before = trace();
    // The restaurant stands by then, and the answered request behind it cannot be booked.
    state.commitFails = true;
    expect((await examples.open(ANNA, BERLIN)).ok).toBe(false);
    expect(trace()).toEqual(before);
  });

  test("one that nobody removes goes by itself after a few days", async () => {
    const { examples, clock, opened, of, registry } = setup();
    // The registry stamps with the real clock.
    clock.now = Date.now();
    await opened(ANNA);
    const real = registry.count();
    await examples.removeOld();
    expect(registry.count()).toBe(real);
    clock.now = Date.now() + EXAMPLE_DAYS * DAY + 1;
    await opened(BEN);
    await examples.removeOld();
    expect(of(ANNA)).toEqual([]);
  });
});

test("examples cannot fill the site", async () => {
  const { registry, examples } = setup();
  for (let i = 0; i < MAX_EXAMPLES * EXAMPLE_CALENDARS.length; i += 1) {
    registry.register({ id: `x${i}`, name: "Example", slotMinutes: 60, timezone: "UTC", owner: `https://issuer.test#x${i}`, example: true });
  }
  const before = registry.count();
  expect((await examples.open(ANNA, BERLIN)).ok).toBe(false);
  expect(registry.count()).toBe(before);
  const guests = EXAMPLE_CALENDARS.flatMap((c) => c.bookings).reduce((n, b) => n + (b.tables?.length ?? 1), 0);
  expect(guests * MAX_EXAMPLES).toBeLessThan(MAX_ROWS / 4);
});
