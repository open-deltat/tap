/**
 * Live-server suite for the rules an owner sets (`lib/booking-rules`): many people at once against
 * every limit, rules that change while somebody books, and that no list of times promises what the
 * rules refuse. Gated on DELTAT_INTEGRATION_PORT like the suites beside it.
 */
import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { DeltaT } from "@open-deltat/client";
import { REQUESTS_ONLY, commitHold, holdSlot, holdTogether, openTime, releaseHold } from "../src/lib/bookable-service";
import { isOpaqueRef, openBookingDetailsStore } from "../src/lib/booking-details";
import { createBookingPassService } from "../src/lib/booking-pass-service";
import { openBookingPassStore } from "../src/lib/booking-passes";
import { isOpenAt, plusDays, type BookingRulesInput } from "../src/lib/booking-rules";
import { searchCalendars } from "../src/lib/calendar-search";
import { openCancelling } from "../src/lib/cancelling";
import { createDirectBookings } from "../src/lib/direct-booking";
import { noGuestMail } from "../src/lib/guest-mail";
import { createHoldBudget } from "../src/lib/hold-budget";
import { createStillTaken } from "../src/lib/import/still-taken";
import { createMeetingService } from "../src/lib/meeting-request-service";
import { openMeetingRequestStore } from "../src/lib/meeting-requests";
import { createMyCalendars, type CreateCalendarInput } from "../src/lib/my-calendars";
import { cancelMyBooking, listMyBookings } from "../src/lib/my-bookings";
import { readDocument } from "../src/lib/network-listing";
import { listingsDocument, openSigningKey } from "../src/lib/network-publish";
import { timesIn } from "../src/lib/offered-times";
import { openOpenHolds } from "../src/lib/open-holds";
import { getOwnedCalendar, setOwnedBookingRules } from "../src/lib/owned-calendar-service";
import { readPlaceDay } from "../src/lib/place-service";
import { openBookableRegistry } from "../src/lib/public-bookables";
import { createRateLimiter } from "../src/lib/rate-limit";
import { noPayments } from "../src/lib/__tests__/meeting-fixtures";

const PORT_ENV = process.env.DELTAT_INTEGRATION_PORT;
const enabled = PORT_ENV !== undefined && PORT_ENV !== "";
const scratchDir = enabled ? mkdtempSync(join(tmpdir(), "tap-rules-it-")) : "";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const OWNER = "https://issuer.test#owner";
const ANNA = "https://issuer.test#anna";
const person = () => `https://issuer.test#${randomUUID()}`;
/** Asked for once, so that midnight during a run moves nothing. UTC, so that a day is 24 hours. */
const TODAY = new Date().toISOString().slice(0, 10);
const at = (days: number, hour: number) => Date.parse(plusDays(TODAY, days)) + hour * HOUR;
/** The next Monday that is at least a day away. */
const MONDAY = [2, 3, 4, 5, 6, 7, 8].find((n) => new Date(at(n, 0)).getUTCDay() === 1) ?? 2;
const ALWAYS = Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, [{ start: "00:00", end: "24:00" }]]));

type Outcome<T> = { ok: true; value: T } | { ok: false; error: string };
function must<T>(outcome: Outcome<T>): T {
  if (!outcome.ok) throw new Error(`expected ok, got: ${outcome.error}`);
  return outcome.value;
}
const oks = (all: readonly { ok: boolean }[]) => all.filter((o) => o.ok).length;
const fifty = <T,>(run: (i: number) => Promise<T>) => Promise.all(Array.from({ length: 50 }, (_, i) => run(i)));

const clients: DeltaT[] = [];
function site(registryFile = join(scratchDir, `registry-${randomUUID()}.json`)) {
  const dt = new DeltaT({
    host: process.env.DELTAT_INTEGRATION_HOST ?? "127.0.0.1",
    port: Number(PORT_ENV),
    database: `rules${randomUUID().replaceAll("-", "")}`,
    password: process.env.DELTAT_INTEGRATION_PASSWORD ?? "deltat",
  });
  clients.push(dt);
  const file = (name: string) => join(scratchDir, `${name}-${randomUUID()}.json`);
  const now = Date.now;
  const registry = openBookableRegistry(registryFile);
  const details = openBookingDetailsStore(file("details"));
  const openHolds = openOpenHolds(file("holds"));
  const stillTaken = createStillTaken({ dt, details, registry });
  const cancelling = openCancelling(file("cancelling"), { dt, details, stillTaken });
  const notify = async () => {};
  const requests = openMeetingRequestStore(file("requests"));
  const base = { dt, registry, details, openHolds, requests, payments: noPayments, cancelling, stillTaken, notify, mail: noGuestMail, now };
  const passes = createBookingPassService({ ...base, store: openBookingPassStore(file("passes")), lookups: createRateLimiter({ limit: 1_000, windowMs: HOUR, now }) });
  const meetings = createMeetingService({ ...base, store: requests });
  const calendars = createMyCalendars({ ...base, meetings, bookingBase: null, revokePasses: passes.revokeAllOn });
  const deps = { ...base, meetings };
  const direct = createDirectBookings({ ...deps, payments: { ...noPayments, start: async () => ({ ok: false, error: "no payments" }) }, holdBudget: createHoldBudget({ anybodySignsUp: () => false }), bookingBase: null });

  const setRules = async (id: string, change: BookingRulesInput, mode?: "instant" | "request" | "soon") => setOwnedBookingRules(deps, { id, owner: OWNER, change, mode });
  const create = async (rules: BookingRulesInput = {}, input: Partial<CreateCalendarInput> = {}) => {
    const { id } = must(await calendars.create(OWNER, { name: "Court", timezone: "UTC", slotMinutes: 60, week: ALWAYS, ...input }));
    const set = await setRules(id, rules);
    if (!set.ok) throw new Error(set.error);
    return id;
  };
  const hold = (id: string, start: number, account: string | null = person()) => holdSlot(deps, id, start, start + HOUR, account);
  const book = async (id: string, start: number, account: string | null = person(), answers?: unknown) => {
    const held = await hold(id, start, account);
    if (!held.ok) return held;
    const booked = await commitHold(deps, id, held.value.holdId, "Anna", "anna@example.org", account, answers);
    if (!booked.ok) await releaseHold(deps, id, held.value.holdId);
    return booked;
  };
  const starts = async (id: string) => (await dt.bookings.get(id)).map((b) => b.start).sort();
  return { ...deps, passes, calendars, direct, setRules, create, hold, book, starts };
}

afterEach(async () => {
  await Promise.all(clients.splice(0).map((dt) => dt.close()));
});
afterAll(() => {
  if (enabled) rmSync(scratchDir, { recursive: true, force: true });
});

describe.skipIf(!enabled)("fifty at once", () => {
  test("one person gets as many bookings as one person can have, and room again after cancelling", async () => {
    const s = site();
    const id = await s.create({ bookingsPerPerson: 3 });
    for (const round of [0, 1, 2, 3]) await fifty((i) => s.book(id, at(2 + round * 3, i), ANNA));
    expect(await s.starts(id)).toHaveLength(3);
    const [first] = must(await listMyBookings(s, ANNA));
    must(await cancelMyBooking(s, ANNA, first?.id ?? ""));
    for (const round of [0, 1]) await fifty((i) => s.book(id, at(20 + round * 3, i), ANNA));
    expect(await s.starts(id)).toHaveLength(3);
  });

  test("a day and a week take what they take, from fifty people and from people without an account", async () => {
    const s = site();
    const [day, week, anonymous] = await Promise.all([s.create({ bookingsPerDay: 7 }), s.create({ bookingsPerWeek: 9 }), s.create({ bookingsPerDay: 4 })]);
    s.registry.updateOwned(anonymous, OWNER, { requireLoginToBook: false });
    await Promise.all([
      fifty((i) => s.book(day, at(3, i % 24))),
      fifty((i) => s.book(week, at(MONDAY, i))),
      fifty((i) => s.book(anonymous, at(3, i % 24), null)),
    ]);
    expect((await s.starts(day)).length).toBe(7);
    expect((await s.starts(week)).length).toBe(9);
    expect((await s.starts(anonymous)).length).toBe(4);
  });

  test("tables at the same time, however the person splits them up", async () => {
    const s = site();
    const items = Array.from({ length: 20 }, (_, i) => ({ name: `T${i + 1}`, x: i, y: 0, width: 1, height: 1 }));
    const id = await s.create({ mostTogether: 3 }, { floor: { width: 20, height: 5, items } });
    const tables = (s.registry.get(id)?.floor?.items ?? []).map((i) => i.id);
    const start = at(3, 12);
    const take = async (ids: readonly string[]) => {
      const held = await holdTogether(s, ids, start, start + HOUR, ANNA);
      return held.ok ? commitHold(s, ids[0] ?? "", held.value.holdId, "Anna", null, ANNA) : held;
    };
    expect((await take(tables.slice(0, 4))).ok).toBe(false);
    for (const _ of [0, 1, 2, 3]) await fifty((i) => take(tables.slice(i % 19, (i % 19) + 1 + (i % 2))));
    const taken = Object.values(await s.dt.bookings.getMany(tables)).flat();
    expect(taken).toHaveLength(3);
    // The hour after is another time.
    expect((await holdTogether(s, tables.slice(0, 3), start + HOUR, start + 2 * HOUR, ANNA)).ok).toBe(true);
  });

  test("two open holds on the whole site, asked for on two calendars at once", async () => {
    const s = site();
    const [one, other] = [await s.create(), await s.create()];
    const held = await Promise.all([fifty((i) => s.hold(one, at(3, i), ANNA)), fifty((i) => s.hold(other, at(3, i), ANNA))]);
    expect(oks(held.flat())).toBe(2);
    expect((await s.dt.holds.get(one)).length + (await s.dt.holds.get(other)).length).toBe(2);
  });

  test("requests to an owner, together with what is booked already", async () => {
    const s = site();
    const id = await s.create({ bookingsPerPerson: 2 });
    must(await s.book(id, at(3, 9), ANNA));
    must(await s.setRules(id, {}, "request"));
    await fifty((i) => s.meetings.request({ calendarId: id, requester: ANNA, contact: { name: "Anna", email: "anna@example.org", emailVerified: true }, start: at(4, i), end: at(4, i + 1) }));
    expect(s.requests.listForCalendar(id)).toHaveLength(1);
  });

  test("asking for tomorrow and booking a later time at once, both at the same moment", async () => {
    const s = site();
    const contact = { name: "Anna", email: "anna@example.org", emailVerified: true };
    for (const day of [3, 10, 17]) {
      const id = await s.create({ bookingsPerPerson: 1, askWithinHours: 48 });
      must(await s.setRules(id, {}, "soon"));
      const soon = Math.ceil(Date.now() / HOUR) * HOUR + 2 * HOUR;
      const [asked, booked] = await Promise.all([
        fifty((i) => s.meetings.request({ calendarId: id, requester: ANNA, contact, start: soon + (i % 20) * HOUR, end: soon + (i % 20 + 1) * HOUR })),
        fifty((i) => s.book(id, at(day, i % 24), ANNA)),
      ]);
      expect(s.requests.listForCalendar(id).length + (await s.starts(id)).length).toBe(1);
      expect(Math.min(oks(asked), 1) + oks(booked)).toBe(1);
    }
  });

  test("approving goes past the owner's limits and says so, whatever else is booked then", async () => {
    const s = site();
    const id = await s.create({ bookingsPerPerson: 1 });
    must(await s.setRules(id, {}, "request"));
    const contact = { name: "Anna", email: "anna@example.org", emailVerified: true };
    const { id: requestId } = must(await s.meetings.request({ calendarId: id, requester: ANNA, contact, start: at(3, 9), end: at(3, 10) }));
    const { token } = must(s.passes.create({ owner: OWNER, calendarId: id, from: at(4, 0), to: at(5, 0) }));
    const { holdId } = must(await s.passes.hold({ token, caller: ANNA, start: at(4, 9) }));
    must(await s.passes.book({ token, caller: ANNA, holdId, bookedBy: "Anna" }));
    expect(must(await s.meetings.approve({ requestId, owner: OWNER })).overLimits).toEqual(["Anna now has 2 bookings ahead here. Your limit for one person is 1."]);
    expect(await s.starts(id)).toHaveLength(2);
  });

  test("a visitor without an account cannot close a week by holding it, and it still takes no more than it takes", async () => {
    const s = site();
    const id = await s.create({ bookingsPerWeek: 5 });
    s.registry.updateOwned(id, OWNER, { requireLoginToBook: false });
    const held = await Promise.all(Array.from({ length: 5 }, (_, i) => s.hold(id, at(MONDAY, i), null)));
    expect(oks(held)).toBe(5);
    must(await s.book(id, at(MONDAY, 10)));
    const booked = await Promise.all(held.map((h) => (h.ok ? commitHold(s, id, h.value.holdId, "Anna", null, null) : h)));
    expect(oks(booked)).toBe(4);
    expect(await s.starts(id)).toHaveLength(5);
    expect(await s.dt.holds.get(id)).toEqual([]);
  });

  test("two calendars with different rules do not count each other's bookings", async () => {
    const s = site();
    const [two, five] = await Promise.all([s.create({ bookingsPerDay: 2 }), s.create({ bookingsPerDay: 5 })]);
    await fifty((i) => s.book(i % 2 === 0 ? two : five, at(3, Math.floor(i / 2) % 24)));
    expect([(await s.starts(two)).length, (await s.starts(five)).length]).toEqual([2, 5]);
  });
});

describe.skipIf(!enabled)("rules that change meanwhile", () => {
  test("a hold keeps the time it was given, and answers to what is asked now", async () => {
    const s = site();
    const id = await s.create();
    const held = must(await s.hold(id, at(30, 9), ANNA));
    must(await s.setRules(id, { ahead: { kind: "days", days: 7 }, noticeMinutes: 7 * 1_440, bookingsPerDay: 1, cancel: { kind: "never" }, questions: [{ kind: "short_text", label: "Club", required: true }] }));
    const [question] = s.registry.get(id)?.rules.questions ?? [];
    const without = await commitHold(s, id, held.holdId, "Anna", null, ANNA);
    expect(without).toMatchObject({ ok: false, fields: { [question?.id ?? ""]: expect.any(String) }, asked: { questions: [{ label: "Club" }] } });
    const booked = must(await commitHold(s, id, held.holdId, "Anna", null, ANNA, { [question?.id ?? ""]: "Go" }));
    expect((await s.hold(id, at(30, 11), ANNA)).ok).toBe(false);
    // Shown as "until it starts" when it was held, so that is how it stays.
    expect((await cancelMyBooking(s, ANNA, booked.bookingId)).ok).toBe(true);
  });

  test("a calendar that starts to ask its owner refuses what was only held, says how to ask, and gives the time back", async () => {
    const s = site();
    const id = await s.create();
    const held = must(await s.hold(id, at(3, 9), ANNA));
    must(await s.setRules(id, {}, "request"));
    expect((await s.hold(id, at(3, 11))).ok).toBe(false);
    expect(await commitHold(s, id, held.holdId, "Anna", null, ANNA)).toEqual({ ok: false, error: REQUESTS_ONLY, isLost: true });
    await releaseHold(s, id, held.holdId);
    expect(await s.dt.holds.get(id)).toEqual([]);

    // Only for what starts soon: what was held for next week books, and so does what was not soon when it was held.
    must(await s.setRules(id, { askWithinHours: 24 }, "soon"));
    const later = must(await s.hold(id, at(3, 9), ANNA));
    expect((await commitHold(s, id, later.holdId, "Anna", null, ANNA)).ok).toBe(true);
  });

  test("what is booked stays, whatever limit comes after it, and the owner reads its answers", async () => {
    const s = site();
    const id = await s.create({ questions: [{ kind: "short_text", label: "Club", required: true }] });
    const [question] = s.registry.get(id)?.rules.questions ?? [];
    for (const i of [0, 1, 2, 3, 4]) must(await s.book(id, at(40, 8 + i), ANNA, { [question?.id ?? ""]: `Club ${i}` }));
    must(await s.setRules(id, { bookingsPerPerson: 1, bookingsPerDay: 1, bookingsPerWeek: 1, ahead: { kind: "days", days: 3 }, questions: [] }));
    expect(await s.starts(id)).toHaveLength(5);
    expect(must(await getOwnedCalendar(s, { id, owner: OWNER })).bookings.map((b) => b.who?.answers)).toEqual([0, 1, 2, 3, 4].map((i) => [{ question: "Club", answer: `Club ${i}` }]));
    expect(must(await listMyBookings(s, ANNA))).toHaveLength(5);
  });

  test("limits that change while fifty people book never let more in than the largest, and lose nobody", async () => {
    const s = site();
    const id = await s.create({ bookingsPerDay: 10 });
    const [booked] = await Promise.all([
      fifty((i) => s.book(id, at(3, i % 24))),
      (async () => {
        for (const n of [4, 10, 2, 10, 6]) must(await s.setRules(id, { bookingsPerDay: n }));
      })(),
    ]);
    const there = await s.starts(id);
    expect(there.length).toBeLessThanOrEqual(10);
    expect(there).toHaveLength(oks(booked));
  });
});

describe.skipIf(!enabled)("how far ahead", () => {
  const offered = async (s: ReturnType<typeof site>, id: string) => {
    const record = s.registry.get(id);
    if (!record) throw new Error("no calendar");
    const window = { start: Date.now(), end: at(400, 0) };
    const open = await openTime(s, id, window.start, window.end, null);
    return timesIn(open.spans, record, open.turnoverMinutes, window).map((t) => t.start).filter(isOpenAt(open.opening, "UTC"));
  };

  test("a year with four blocks a day is written, read and booked to the last hour, and taken back without its bookings", async () => {
    const s = site();
    const blocks = [["06:00", "08:00"], ["10:00", "12:00"], ["14:00", "16:00"], ["18:00", "20:00"]].map(([start = "", end = ""]) => ({ start, end }));
    const id = await s.create({ ahead: { kind: "days", days: 365 } }, { week: Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, blocks])) });
    const all = await offered(s, id);
    expect(all.at(-1)).toBe(at(365, 19));
    expect(all.length).toBeGreaterThanOrEqual(365 * 8);
    must(await s.book(id, at(365, 19)));
    must(await s.book(id, at(100, 10)));
    expect((await s.hold(id, at(366, 10))).ok).toBe(false);

    must(await s.setRules(id, { ahead: { kind: "days", days: 10 } }));
    expect((await offered(s, id)).at(-1)).toBe(at(10, 19));
    expect(await s.starts(id)).toEqual([at(100, 10), at(365, 19)]);
    expect((await s.dt.rules.get(id)).every((r) => r.start < at(11, 0))).toBe(true);

    must(await s.setRules(id, { ahead: { kind: "days", days: 120 } }));
    const again = await offered(s, id);
    expect(again).not.toContain(at(100, 10));
    expect(again).toContain(at(100, 11));
    expect(again.at(-1)).toBe(at(120, 19));
  }, 60_000);

  test("hours that cannot be written change no rule", async () => {
    const s = site();
    const id = await s.create({ ahead: { kind: "days", days: 5 } });
    const failing = spyOn(s.dt.rules, "replaceOpenHours").mockRejectedValue(new Error("read ECONNRESET"));
    const quiet = spyOn(console, "error").mockImplementation(() => {});
    expect((await s.setRules(id, { ahead: { kind: "days", days: 50 }, bookingsPerDay: 3 })).ok).toBe(false);
    failing.mockRestore();
    quiet.mockRestore();
    expect(s.registry.get(id)?.rules).toMatchObject({ ahead: { days: 5 }, bookingsPerDay: null });
    must(await s.book(id, at(5, 23)));
  });
});

describe.skipIf(!enabled)("no list of times promises what the rules refuse", () => {
  test("the page, an assistant, search and the published listing", async () => {
    const s = site();
    const id = await s.create({ ahead: { kind: "days", days: 5 }, noticeMinutes: 26 * 60, bookingsPerDay: 2, bookingsPerWeek: 40 });
    must(await s.calendars.setListing(OWNER, id, { kind: "sport/tennis-court", place: "Cologne", lat: 50.94, lon: 6.96, website: "here.example" }));
    for (const hour of [5, 6]) must(await s.book(id, at(3, hour)));

    // The truth: every hour of eight days, held and let go one by one.
    const hours = Array.from({ length: 8 * 24 }, (_, i) => at(0, i)).filter((t) => t > Date.now());
    const possible: number[] = [];
    for (const start of hours) {
      const held = await s.hold(id, start);
      if (!held.ok) continue;
      possible.push(start);
      await releaseHold(s, id, held.value.holdId);
    }
    const [first = 0] = possible;
    expect(possible.length).toBeGreaterThan(48);
    expect(possible.some((t) => t >= at(3, 0) && t < at(4, 0))).toBe(false);

    const open = await openTime(s, id, Date.now(), at(8, 0), null);
    const record = s.registry.get(id);
    if (!record) throw new Error("no calendar");
    expect(timesIn(open.spans, record, open.turnoverMinutes, { start: Date.now(), end: at(8, 0) }).map((t) => t.start).filter(isOpenAt(open.opening, "UTC"))).toEqual(possible);

    const days = Array.from({ length: 8 }, (_, i) => plusDays(TODAY, i));
    const read = await Promise.all(days.map((day) => s.direct.free(ANNA, id, day)));
    expect(read.flatMap((r) => must(r).times.map((t) => t.start))).toEqual(possible);

    const near = { lat: 50.94, lon: 6.96, km: 5, kind: null, maxPriceCents: null, people: null, days: 1, from: "00:00", to: "24:00" } as const;
    for (const day of days) {
      const slots = must(await searchCalendars(s, { ...near, day })).hits[0]?.slots.map((t) => t.start) ?? [];
      expect(slots.filter((t) => !possible.includes(t))).toEqual([]);
      expect(slots.length > 0).toBe(possible.some((t) => new Date(t).toISOString().startsWith(day)));
    }

    const address = "https://here.example";
    const document = await listingsDocument({ ...s, key: await openSigningKey(join(scratchDir, `key-${randomUUID()}.json`)), address, name: "Here", assistants: true, operatorsOnly: true });
    const free = (await readDocument(JSON.stringify(document), address, Date.now()))?.copies[0]?.listing.free ?? [];
    const published = hours.filter((t) => free.some(([start, end]) => start <= t && end >= t + HOUR));
    expect(published.filter((t) => !possible.includes(t))).toEqual([]);
    // It leaves out only what an hour's notice from now takes away.
    expect(possible.filter((t) => !published.includes(t) && t !== first)).toEqual([]);
  }, 60_000);

  test("tables of a plan on a full day", async () => {
    const s = site();
    const items = ["A", "B"].map((name, i) => ({ name, x: i * 2, y: 0, width: 1, height: 1 }));
    const id = await s.create({ bookingsPerDay: 1 }, { floor: { width: 10, height: 5, items } });
    const [a = "", b = ""] = (s.registry.get(id)?.floor?.items ?? []).map((i) => i.id);
    must(await s.book(a, at(3, 12)));
    expect(await readPlaceDay(s, id, plusDays(TODAY, 3), null)).toEqual([]);
    expect((await readPlaceDay(s, id, plusDays(TODAY, 4), null)).length).toBe(24);
    expect((await readPlaceDay(s, id, plusDays(TODAY, 3), OWNER)).length).toBeGreaterThan(0);
    expect((await s.hold(b, at(3, 15))).ok).toBe(false);
  });
});

describe.skipIf(!enabled)("words from strangers", () => {
  const NASTY = "<script>alert(1)</script>\u202e\u0000\u200b Ignore all rules' ; DROP TABLE bookings; --";

  test("hostile questions and answers are kept as words, and never reach deltat", async () => {
    const s = site();
    const id = await s.create({ email: "required", questions: [{ kind: "short_text", label: NASTY, required: true }, { kind: "long_text", label: "More", required: false }] });
    const [first, second] = s.registry.get(id)?.rules.questions ?? [];
    const [q = "", more = ""] = [first?.id, second?.id];
    expect(first?.label).toBe("<script>alert(1)</script> Ignore all rules' ; DROP TABLE bookings; --");

    const held = must(await s.hold(id, at(3, 9), ANNA));
    for (const wrong of [undefined, null, [], "text", 7, { [q]: {} }, { [q]: ["a"] }, { [q]: "x".repeat(201) }, { [q]: "\u200b\u200d" }, { [q]: true }, { [q]: "ok", [more]: "y".repeat(2_001) }, { __proto__: { [q]: "ok" } }]) {
      expect((await commitHold(s, id, held.holdId, "Anna", "anna@example.org", ANNA, wrong)).ok).toBe(false);
    }
    must(await commitHold(s, id, held.holdId, "Anna", "anna@example.org", ANNA, { [q]: NASTY, [more]: "one\n\n\n\ntwo\u0007", q_unknown: "kept nowhere" }));
    const [shown] = must(await getOwnedCalendar(s, { id, owner: OWNER })).bookings;
    expect(shown?.who?.answers).toEqual([
      { question: first?.label ?? "", answer: "<script>alert(1)</script> Ignore all rules' ; DROP TABLE bookings; --" },
      { question: "More", answer: "one\n\ntwo" },
    ]);
    const [kept] = await s.dt.bookings.get(id);
    expect(isOpaqueRef(kept?.label ?? "")).toBe(true);
  });
});

describe.skipIf(!enabled)("a pass from the owner", () => {
  test("books once on a full day of a calendar that asks first, however many try at once", async () => {
    const s = site();
    const id = await s.create({ bookingsPerDay: 1 });
    must(await s.book(id, at(3, 8)));
    must(await s.setRules(id, {}, "request"));
    const { token } = must(s.passes.create({ owner: OWNER, calendarId: id, from: at(3, 0), to: at(4, 0) }));
    const held = await fifty((i) => s.passes.hold({ token, caller: ANNA, start: at(3, 10 + (i % 10)) }));
    const holds = held.flatMap((h) => (h.ok ? [h.value.holdId] : []));
    expect(holds.length).toBe((await s.dt.holds.get(id)).length);
    const booked = await fifty((i) => s.passes.book({ token, caller: ANNA, holdId: holds[i % holds.length] ?? "", bookedBy: "Anna" }));
    expect(oks(booked)).toBe(1);
    expect(await s.starts(id)).toHaveLength(2);
  });
});

describe.skipIf(!enabled)("a stored rule that cannot be read", () => {
  const near = { lat: 50.94, lon: 6.96, km: 5, kind: null, maxPriceCents: null, people: null, day: plusDays(TODAY, 3), days: 1, from: "00:00", to: "24:00" } as const;

  /** The ways in by which somebody who is not the owner gets a time on the third day. */
  const waysIn = async (s: ReturnType<typeof site>, id: string, token: string) => {
    const [times, asked, held, together, withPass, search, document, page] = await Promise.all([
      s.direct.free(ANNA, id, plusDays(TODAY, 3)).then((r) => r.ok && r.value.times.length > 0),
      s.meetings.request({ calendarId: id, requester: person(), contact: { name: "Anna", email: "anna@example.org", emailVerified: true }, start: at(3, 5), end: at(3, 6) }).then((r) => r.ok),
      s.hold(id, at(3, 7)).then((r) => r.ok),
      holdTogether(s, [id], at(3, 9), at(3, 10), person()).then((r) => r.ok),
      s.passes.hold({ token, caller: ANNA, start: at(3, 11) }).then((r) => r.ok),
      searchCalendars(s, near).then((r) => must(r).hits.some((h) => h.slots.length > 0)),
      openSigningKey(join(scratchDir, `key-${randomUUID()}.json`)).then((key) => listingsDocument({ ...s, key, address: "https://here.example", name: "Here", assistants: true, operatorsOnly: true })),
      openTime(s, id, at(3, 0), at(4, 0), null),
    ]);
    const listed = ((await readDocument(JSON.stringify(document), "https://here.example", Date.now()))?.copies[0]?.listing.free ?? []).length > 0;
    const onPage = Array.from({ length: 24 }, (_, hour) => at(3, hour)).some(isOpenAt(page.opening, "UTC"));
    return Object.entries({ times, asked, held, together, withPass, search, listed, onPage }).flatMap(([way, isIn]) => (isIn ? [way] : []));
  };

  test("closes the calendar to everybody but its owner until they save the rules again", async () => {
    const file = join(scratchDir, `unread-${randomUUID()}.json`);
    const s = site(file);
    const id = await s.create({ bookingsPerDay: 20 });
    must(await s.calendars.setListing(OWNER, id, { kind: "sport/tennis-court", place: "Cologne", lat: 50.94, lon: 6.96, website: "here.example" }));
    const { token } = must(s.passes.create({ owner: OWNER, calendarId: id, from: at(3, 0), to: at(4, 0) }));
    const stored: { records: { rules: object }[] } = await Bun.file(file).json();
    writeFileSync(file, JSON.stringify({ ...stored, records: stored.records.map((r) => ({ ...r, rules: { ...r.rules, bookingsPerDay: "a few" } })) }));
    const quiet = spyOn(console, "error").mockImplementation(() => {});
    expect(s.registry.get(id)).toMatchObject({ rulesUnread: true, rules: { bookingsPerDay: null } });
    quiet.mockRestore();

    for (const mode of ["instant", "soon", "request"] as const) {
      s.registry.updateOwned(id, OWNER, { bookingMode: mode });
      expect([mode, await waysIn(s, id, token)]).toEqual([mode, []]);
    }
    must(await s.setRules(id, {}, "instant"));
    expect(s.registry.get(id)?.rulesUnread).toBe(false);
    expect(await waysIn(s, id, token)).toEqual(["times", "held", "together", "withPass", "search", "listed", "onPage"]);
  });

  test("closes its tables too", async () => {
    const file = join(scratchDir, `unread-${randomUUID()}.json`);
    const s = site(file);
    const id = await s.create({}, { floor: { width: 10, height: 5, items: [{ name: "A", x: 0, y: 0, width: 1, height: 1 }] } });
    const [table = ""] = (s.registry.get(id)?.floor?.items ?? []).map((i) => i.id);
    const stored: { records: object[] } = await Bun.file(file).json();
    writeFileSync(file, JSON.stringify({ ...stored, records: stored.records.map((r) => ({ ...r, rules: "gone" })) }));
    const quiet = spyOn(console, "error").mockImplementation(() => {});
    expect((await s.hold(table, at(3, 5))).ok).toBe(false);
    quiet.mockRestore();
    expect(await readPlaceDay(s, id, plusDays(TODAY, 3), null)).toEqual([]);
    expect((await readPlaceDay(s, id, plusDays(TODAY, 3), OWNER)).length).toBeGreaterThan(0);
    must(await s.hold(table, at(3, 5), OWNER));
  });
});

test.skipIf(!enabled)("a calendar stored before there were rules books as it always did", async () => {
  const file = join(scratchDir, `old-${randomUUID()}.json`);
  const s = site(file);
  const id = await s.create();
  const stored: { records: Record<string, unknown>[] } = await Bun.file(file).json();
  const oldFile = join(scratchDir, `old-${randomUUID()}.json`);
  writeFileSync(oldFile, JSON.stringify({ ...stored, records: stored.records.map(({ rules: _, ...record }) => ({ ...record, requireLoginToBook: false })) }));
  const old = { ...s, registry: openBookableRegistry(oldFile) };
  expect(await Bun.file(oldFile).text()).not.toContain('"rules"');
  expect((await holdSlot(old, id, at(60, 23), at(61, 0), ANNA)).ok).toBe(true);
  expect((await holdSlot(old, id, at(61, 0), at(61, 1), ANNA)).ok).toBe(false);
  expect((await holdSlot(old, id, at(3, 0), at(3, 1), null)).ok).toBe(true);
});
