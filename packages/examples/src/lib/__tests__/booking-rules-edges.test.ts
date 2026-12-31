import { describe, expect, spyOn, test } from "bun:test";
import { commitHold, holdSlot, openTime } from "../bookable-service";
import { DEFAULT_RULES, type BookingRules } from "../booking-rules";
import { searchCalendars } from "../calendar-search";
import { listingsDocument, openSigningKey } from "../network-publish";
import { setOwnedBookingRules } from "../owned-calendar-service";
import { call, connect, endpoint } from "./mcp-fixtures";
import { ANNA, BEN, MIN, NOW, OWNER, annaContact, setupMeetings, tmpPath } from "./meeting-fixtures";

// Where rules meet each other, or meet an owner's slip: a year typed short, two ways in at once, a
// question reworded while somebody answers it. Each of these got past the rules once.

const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const ALWAYS_OPEN = Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, [{ start: "00:00", end: "24:00" }]]));
/** Monday 7 January 2036, 00:00 UTC, two days after now. */
const MON = Date.UTC(2036, 0, 7);

function setup(rules: Partial<BookingRules> = {}, bookingMode: "instant" | "request" | "soon" = "instant") {
  const f = setupMeetings({ mode: "instant" });
  f.state.free = [{ start: NOW - DAY, end: NOW + 400 * DAY }];
  const add = (id: string, own: Partial<BookingRules>) => {
    f.registry.register({ id, name: id, slotMinutes: 60, timezone: "UTC", owner: OWNER });
    f.registry.updateOwned(id, OWNER, { week: ALWAYS_OPEN, requireLoginToBook: false, bookingMode, rules: { ...DEFAULT_RULES, ...own } });
    f.state.resources.set(id, { id, parentId: null, name: id, capacity: 1, bufferAfter: null });
  };
  add("a", rules);
  const setRules = (change: unknown, id = "a") => setOwnedBookingRules(f, { id, owner: OWNER, change });
  const hold = (start: number, account: string | null) => holdSlot(f, "a", start, start + HOUR, account);
  const commit = (holdId: string, account: string | null, answers?: unknown, name = "Anna") => commitHold(f, "a", holdId, name, null, account, answers);
  const book = async (start: number, account: string | null) => {
    const held = await hold(start, account);
    return held.ok ? commit(held.value.holdId, account) : held;
  };
  const ask = (start: number, more: Partial<Parameters<typeof f.service.request>[0]> = {}) =>
    f.service.request({ calendarId: "a", requester: ANNA, contact: annaContact, start, end: start + HOUR, ...more });
  const booked = async () => (await f.dt.bookings.get("a")).map((b) => b.start);
  const questions = () => f.registry.get("a")?.rules.questions ?? [];
  return { ...f, add, setRules, hold, commit, book, ask, booked, questions };
}
function must<T>(outcome: { ok: true; value: T } | { ok: false; error: string }): T {
  if (!outcome.ok) throw new Error(outcome.error);
  return outcome.value;
}

describe("dates nobody meant", () => {
  const dates = (from: string, to: string) => ({ ahead: { kind: "dates", from, to } });

  test.each([
    ["the year 27 instead of 2027", "0027-01-05", "2036-02-05", "ahead.from", "Check the year"],
    ["both in the year 27", "0027-01-05", "0027-02-05", "ahead.from", "Check the year"],
    ["a first day long past", "2034-12-31", "2036-02-05", "ahead.from", "more than a year ago"],
    ["a last day farther away than anybody can book", "2036-01-05", "2037-01-05", "ahead.to", "365 days"],
    ["the year 9999", "9999-12-31", "9999-12-31", "ahead.from", "Check the year"],
    ["days that are over", "2035-12-01", "2036-01-04", "ahead.to", "over"],
  ])("%s", async (_, from, to, field, why) => {
    const { setRules, registry } = setup();
    expect(await setRules(dates(from, to))).toMatchObject({ ok: false, fields: { [field]: expect.stringContaining(why) } });
    expect(registry.get("a")?.rules).toEqual(DEFAULT_RULES);
  });

  test("the first and the last day that make sense", async () => {
    const { setRules } = setup();
    expect((await setRules(dates("2035-01-05", "2036-01-05"))).ok).toBe(true);
    expect((await setRules(dates("2036-01-05", "2037-01-04"))).ok).toBe(true);
  });

  test("dates that ran out since they were set do not stand in the way of another rule", async () => {
    const { setRules, clock } = setup();
    must(await setRules(dates("2036-01-05", "2036-01-10")));
    clock.now = NOW + 30 * DAY;
    expect((await setRules({ ...dates("2036-01-05", "2036-01-10"), noticeMinutes: 0, email: "none" })).ok).toBe(true);
  });

  test("a calendar whose rules cannot be worked out takes neither search nor the published listings with it", async () => {
    const { add, registry, dt, now } = setup();
    add("broken", {});
    const listing = { kind: "sport/tennis-court", place: "Cologne", lat: 50.94, lon: 6.96, website: "https://club.example/" } as const;
    for (const id of ["a", "broken"]) registry.updateOwned(id, OWNER, { listing });
    registry.updateOwned("broken", OWNER, { rules: { ...DEFAULT_RULES, ahead: { kind: "dates", from: "0027-01-05", to: "2036-02-05" } } });
    const logged = spyOn(console, "error").mockImplementation(() => {});
    const found = await searchCalendars({ dt, registry, now }, { lat: 50.94, lon: 6.96, km: 5, kind: null, maxPriceCents: null, people: null, day: "2036-01-07", days: 1, from: "00:00", to: "24:00" });
    expect(must(found).hits.map((h) => h.id)).toEqual(["a"]);
    const document = await listingsDocument({ dt, registry, key: await openSigningKey(tmpPath("edges-key")), address: "https://book.club.example", name: "Club", assistants: true, operatorsOnly: true, now });
    expect(document.listings).toHaveLength(1);
    expect(logged).toHaveBeenCalledWith(expect.stringContaining("broken"), expect.anything());
    logged.mockRestore();
  });
});

describe("one booking per person, however they go about it", () => {
  const soon = () => setup({ bookingsPerPerson: 1, askWithinHours: 72 }, "soon");
  const [NEAR, FAR] = [MON, MON + 5 * DAY];

  test("asked first, then booked", async () => {
    const { ask, book, booked, service } = soon();
    const { id } = must(await ask(NEAR));
    expect(await book(FAR, ANNA)).toEqual({ ok: false, error: "One person can have 1 booking ahead here, counting the requests you are waiting for. Withdraw one first, or wait for the answer." });
    expect((await book(FAR, BEN)).ok).toBe(true);
    must(await service.approve({ requestId: id, owner: OWNER }));
    expect(await booked()).toHaveLength(2);
    expect((await book(FAR + HOUR, ANNA)).ok).toBe(false);
  });

  test("held first, then asked, with room again once a request is withdrawn", async () => {
    const { ask, book, hold, service } = soon();
    const { id } = must(await ask(NEAR));
    must(service.withdraw({ requestId: id, requester: ANNA }));
    must(await hold(FAR, ANNA));
    expect((await ask(NEAR)).ok).toBe(false);
    expect((await book(FAR + HOUR, ANNA)).ok).toBe(false);
  });

  test("asking and holding at the same moment, many times over", async () => {
    const { ask, book, booked, state, service, store } = soon();
    state.latencyMs = 1;
    await Promise.all(Array.from({ length: 30 }, (_, i) => (i % 2 === 0 ? ask(NEAR + i * HOUR) : book(FAR + i * HOUR, ANNA))));
    for (const r of store.listForRequester(ANNA)) await service.approve({ requestId: r.id, owner: OWNER });
    expect(await booked()).toHaveLength(1);
  });

  test("an owner who approves is told when that is more than their own limits, and is not stopped", async () => {
    const { ask, book, booked, service, registry } = setup({ askWithinHours: 72 }, "soon");
    const [first, second] = [must(await ask(NEAR)), must(await ask(NEAR + HOUR))];
    must(await book(FAR, ANNA));
    registry.updateOwned("a", OWNER, { rules: { ...DEFAULT_RULES, askWithinHours: 72, bookingsPerPerson: 2, bookingsPerDay: 1 } });
    expect(must(await service.approve({ requestId: first.id, owner: OWNER })).overLimits).toEqual([]);
    expect(must(await service.approve({ requestId: second.id, owner: OWNER })).overLimits).toEqual([
      "Anna Example now has 3 bookings ahead here. Your limit for one person is 2.",
      "Mon 7 Jan now has 2 bookings. Your limit for a day is 1.",
    ]);
    expect(await booked()).toHaveLength(3);
  });
});

describe("a question that changes while somebody answers it", () => {
  const ALLERGIES = { kind: "short_text", label: "Any allergies?", required: true } as const;

  test("reworded, it is a new question, so the old answer never stands under it", async () => {
    const { setRules, hold, commit, questions } = setup();
    must(await setRules({ questions: [ALLERGIES] }));
    const [before] = questions();
    const held = must(await hold(MON, ANNA));
    must(await setRules({ questions: [{ ...ALLERGIES, id: before?.id, label: "May we film you?" }] }));
    const [after] = questions();
    expect(after?.id).not.toBe(before?.id);
    expect(await commit(held.holdId, ANNA, { [before?.id ?? ""]: "No" })).toMatchObject({ ok: false, fields: { [after?.id ?? ""]: expect.any(String) }, asked: { questions: [{ label: "May we film you?" }] } });
    expect((await commit(held.holdId, ANNA, { [after?.id ?? ""]: "Rather not" })).ok).toBe(true);
  });

  test("an optional one is shown as well before the booking goes through without it", async () => {
    const { setRules, hold, commit, questions } = setup();
    must(await setRules({ questions: [{ ...ALLERGIES, required: false }] }));
    const [before] = questions();
    const held = must(await hold(MON, ANNA));
    must(await setRules({ questions: [{ ...ALLERGIES, required: false, id: before?.id, label: "May we film you?" }] }));
    const [after] = questions();
    expect(await commit(held.holdId, ANNA, { [before?.id ?? ""]: "No" })).toMatchObject({ ok: false, fields: { [after?.id ?? ""]: expect.any(String) } });
    expect((await commit(held.holdId, ANNA, {})).ok).toBe(true);
  });

  test("its kind and its choices make it another question, and what only makes it stricter does not", async () => {
    const { setRules, questions } = setup();
    const CHOICE = { kind: "choice", label: "Where?", required: true, options: ["Inside", "Outside"] } as const;
    must(await setRules({ questions: [CHOICE] }));
    const id = questions()[0]?.id;
    const next = async (question: object) => {
      must(await setRules({ questions: [{ ...question, id: questions()[0]?.id }] }));
      return questions()[0]?.id;
    };
    expect(await next({ ...CHOICE, required: false })).toBe(id);
    const other = await next({ ...CHOICE, options: ["Inside", "Terrace"] });
    expect(other).not.toBe(id);
    expect(await next({ kind: "yes_no", label: "Where?", required: true })).not.toBe(other);
  });

  test("an id from a question that is gone does not come back with other words", async () => {
    const { setRules, questions } = setup();
    must(await setRules({ questions: [ALLERGIES] }));
    const id = questions()[0]?.id;
    must(await setRules({ questions: [] }));
    must(await setRules({ questions: [{ ...ALLERGIES, id, label: "May we film you?" }] }));
    expect(questions()[0]?.id).not.toBe(id);
  });
});

describe("rules under which nobody could ever book", () => {
  test.each([
    ["more notice than people see ahead", { noticeMinutes: 14 * 1_440, ahead: { kind: "days", days: 7 } }],
    ["exactly as much, because today counts too", { noticeMinutes: 8 * 1_440, ahead: { kind: "days", days: 7 } }],
    ["a last day that the notice has already closed", { noticeMinutes: 3 * 1_440, ahead: { kind: "dates", from: "2036-01-05", to: "2036-01-07" } }],
  ])("%s", async (_, change) => {
    const { setRules } = setup();
    expect(await setRules(change)).toMatchObject({ ok: false, fields: { noticeMinutes: expect.stringContaining("Nobody could book") } });
  });

  test("what works at least just after midnight is the owner's own choice", async () => {
    const { setRules } = setup();
    // The last time of a day begins at 23:00.
    const notice = 7 * 1_440 + 23 * 60;
    expect((await setRules({ noticeMinutes: notice, ahead: { kind: "days", days: 7 } })).ok).toBe(false);
    expect((await setRules({ noticeMinutes: notice - 1, ahead: { kind: "days", days: 7 } })).ok).toBe(true);
  });

  test("an assistant hears it when saving, and later that the days are over", async () => {
    const { deps, meetings } = endpoint();
    const owner = await connect(deps, "owner");
    const refused = await call(owner, "update_calendar", { calendar_id: "cal1", booking_rules: { noticeMinutes: 14 * 1_440, ahead: { kind: "days", days: 7 } } });
    expect(refused).toMatchObject({ isError: true, body: { message: expect.stringContaining("Nobody could book") } });
    expect((await call(owner, "update_calendar", { calendar_id: "cal1", booking_rules: { ahead: { kind: "dates", from: "2036-01-05", to: "2036-01-10" } } })).body).not.toHaveProperty("nobody_can_book");
    meetings.clock.now = NOW + 30 * DAY;
    expect((await call(owner, "update_calendar", { calendar_id: "cal1", booking_rules: { email: "none" } })).body).toMatchObject({ nobody_can_book: expect.stringContaining("over") });
  });
});

describe("visitors without an account", () => {
  test("cannot close a week by holding it, and still never book more than it takes", async () => {
    const { hold, commit, book, booked } = setup({ bookingsPerWeek: 2 });
    const held = [must(await hold(MON, null)), must(await hold(MON + HOUR, null)), must(await hold(MON + 2 * HOUR, null))];
    expect((await book(MON + 3 * HOUR, ANNA)).ok).toBe(true);
    const outcomes = await Promise.all(held.map((h) => commit(h.holdId, null)));
    expect(outcomes.map((o) => o.ok)).toEqual([true, false, false]);
    expect(outcomes[1]).toMatchObject({ error: expect.stringContaining("The week of Mon 7 Jan is full") });
    expect(await booked()).toHaveLength(2);
  });

  test("somebody with an account who holds the last place after them does not take it from them", async () => {
    const { hold, commit } = setup({ bookingsPerDay: 1 });
    const visitor = must(await hold(MON, null));
    const anna = must(await hold(MON + HOUR, ANNA));
    expect((await commit(visitor.holdId, null)).ok).toBe(true);
    expect(await commit(anna.holdId, ANNA)).toMatchObject({ ok: false, isLost: true, error: expect.stringContaining("is full") });
  });

  test("what was refused is given back at once", async () => {
    const { hold, commit, book, openHolds, state } = setup({ bookingsPerDay: 1 });
    const visitor = must(await hold(MON, null));
    must(await book(MON + HOUR, ANNA));
    expect((await commit(visitor.holdId, null)).ok).toBe(false);
    expect(openHolds.on(["a"])).toEqual([]);
    expect(state.released).toContain(visitor.holdId);
  });
});

describe("asking again for the same time", () => {
  test("the owner reads the last answers and note, and it is still one request", async () => {
    const { ask, setRules, questions, store, notices } = setup({}, "request");
    must(await setRules({ questions: [{ kind: "number", label: "How many?", required: true, min: null, max: null }] }));
    const q = questions()[0]?.id ?? "";
    const first = must(await ask(MON, { answers: { [q]: 2 }, note: "Dinner" }));
    const second = must(await ask(MON, { answers: { [q]: 3 }, note: "Lunch" }));
    expect(second).toMatchObject({ id: first.id, note: "Lunch", answers: [{ question: "How many?", answer: "3" }] });
    expect(store.listForCalendar("a")).toEqual([second]);
    expect(must(await ask(MON, { answers: { [q]: 3 }, note: "Lunch" }))).toEqual(second);
    expect(notices).toHaveLength(1);
  });

  test("an owner who is approving it books what they read", async () => {
    const { ask, service, state, details } = setup({}, "request");
    const { id } = must(await ask(MON, { note: "Dinner" }));
    state.latencyMs = 20;
    const approving = service.approve({ requestId: id, owner: OWNER });
    expect(await ask(MON, { note: "Lunch" })).toMatchObject({ ok: false, error: expect.stringContaining("approving") });
    must(await approving);
    expect((await details.forAccount(ANNA))[0]?.note).toBe("Dinner");
  });
});

test("a sign-in that shares no email: the person's assistant gives one where the owner needs it", async () => {
  const { deps, meetings } = endpoint({ contactFor: async () => ({ name: "Nora", email: null, emailVerified: false }) });
  const rules = { ...DEFAULT_RULES, email: "required" } as const;
  meetings.registry.updateOwned("cal1", OWNER, { rules });
  meetings.registry.updateOwned("cal2", BEN, { rules });
  const nora = await connect(deps, "stranger");
  const start = new Date(MON + 10 * HOUR).toISOString();

  expect(await call(nora, "request_meeting", { calendar_id: "cal1", start })).toMatchObject({ isError: true, body: { missing: [{ field: "email" }] } });
  must(await meetings.service.request({ calendarId: "cal1", requester: BEN, contact: { name: "Ben", email: "ben@example.org", emailVerified: true }, start: MON + 12 * HOUR, end: MON + 12.5 * HOUR }));
  expect((await call(nora, "request_meeting", { calendar_id: "cal1", start, your_email: "nora@example.org" })).body).toMatchObject({ status: "pending" });
  expect(meetings.requests.listForCalendar("cal1").find((r) => r.contact.name === "Nora")?.contact).toEqual({ name: "Nora", email: "nora@example.org", emailVerified: false });

  const { hold_id } = (await call(nora, "hold_time", { calendar_id: "cal2", start })).body;
  expect((await call(nora, "book_held_time", { hold_id, expected_price_cents: 0 })).isError).toBe(true);
  expect((await call(nora, "book_held_time", { hold_id, expected_price_cents: 0, your_email: "nora@example.org" })).body).toMatchObject({ booked: true });

  const { token } = must(meetings.passes.create({ owner: OWNER, calendarId: "cal1", from: MON, to: MON + DAY }));
  const held = (await call(nora, "hold_with_pass", { pass: token, start: new Date(MON + 14 * HOUR).toISOString() })).body;
  expect((await call(nora, "book_with_pass", { pass: token, hold_id: held.hold_id })).isError).toBe(true);
  expect((await call(nora, "book_with_pass", { pass: token, hold_id: held.hold_id, your_email: "nora@example.org" })).body).toMatchObject({ booked: true });
});

test("an owner's assistant is told which addresses nobody has checked", async () => {
  const { deps } = endpoint({ contactFor: async () => ({ name: "Nora", email: null, emailVerified: false }) });
  const nora = await connect(deps, "stranger");
  const owner = await connect(deps, "owner");
  await call(nora, "request_meeting", { calendar_id: "cal1", start: new Date(MON + 10 * HOUR).toISOString(), your_email: "boss@example.org" });
  expect((await call(owner, "list_meeting_requests", { calendar_id: "cal1" })).body).toMatchObject({ requests: [{ requested_by: { email: "boss@example.org", emailVerified: false } }] });
  const about = (await owner.listTools()).tools.find((t) => t.name === "list_meeting_requests")?.description;
  expect(about).toContain("only when emailVerified is true");
  expect(about).not.toContain("as their sign-in states them");
});

test("a verified address is never replaced by a typed one", async () => {
  const { deps, meetings } = endpoint();
  const anna = await connect(deps, "anna");
  await call(anna, "request_meeting", { calendar_id: "cal1", start: new Date(MON + 10 * HOUR).toISOString(), your_email: "somebody@example.org" });
  expect(meetings.requests.listForCalendar("cal1")[0]?.contact).toEqual(annaContact);
});

describe("text that shows nothing", () => {
  // Hangul fillers, a braille cell without dots, a joiner and variation selectors: letters or symbols to Unicode, empty to people.
  const EMPTY = ["\u3164", "\u115f\u1160", "\uffa0 \uffa0", "\u2800\u2800", "\u034f", "\ufe0f", "\u200b\u3164"];

  test.each(EMPTY.map((text) => [text.codePointAt(0)?.toString(16), text]))("U+%s is no question, no answer and no name", async (_, text) => {
    const { setRules, hold, commit, questions } = setup();
    expect(await setRules({ questions: [{ kind: "short_text", label: text, required: true }] })).toMatchObject({ ok: false, fields: { "questions.0.label": "Write the question." } });
    must(await setRules({ questions: [{ kind: "short_text", label: "Club", required: true }] }));
    const q = questions()[0]?.id ?? "";
    const held = must(await hold(MON, ANNA));
    expect(await commit(held.holdId, ANNA, { [q]: text })).toMatchObject({ ok: false, fields: { [q]: "This has to be answered." } });
    expect((await commit(held.holdId, ANNA, { [q]: "Go" }, text)).ok).toBe(false);
  });

  test("what is really written with them stays as it is", async () => {
    const { setRules, questions } = setup();
    must(await setRules({ questions: [{ kind: "short_text", label: "I \u2764\ufe0f tennis, and \u1112\u1161\u11ab\u1160", required: true }] }));
    expect(questions()[0]?.label).toBe("I \u2764\ufe0f tennis, and \u1112\u1161\u11ab\u1160");
  });
});

test("a hold that runs out while it is being booked keeps counting until that is settled", async () => {
  const { hold, commit, clock, booked, dt } = setup({ bookingsPerPerson: 1 });
  const held = must(await hold(MON, ANNA));
  const { commit: now } = dt.holds;
  // deltat has booked it, and its answer takes longer than the hold lives.
  const answer = Promise.withResolvers<void>();
  const slow = spyOn(dt.holds, "commit").mockImplementation(async (...args) => {
    const done = await now(...args);
    await answer.promise;
    return done;
  });
  clock.now = held.expiresAt - 1;
  const first = commit(held.holdId, ANNA);
  await Bun.sleep(5);
  clock.now = held.expiresAt + 1;
  expect((await hold(MON + HOUR, ANNA)).ok).toBe(false);
  answer.resolve();
  expect((await first).ok).toBe(true);
  expect((await hold(MON + HOUR, ANNA)).ok).toBe(false);
  expect(await booked()).toHaveLength(1);
  slow.mockRestore();
});

test("a guest of a calendar whose time ran out is not promised times that follow", async () => {
  const { registry, dt, clock } = setup({ ahead: { kind: "dates", from: "2036-01-05", to: "2036-01-06" } });
  clock.now = NOW + 30 * DAY;
  const { opening } = await openTime({ registry, dt, now: () => clock.now }, "a", clock.now, clock.now + DAY, null);
  expect(opening.from).toBeGreaterThanOrEqual(opening.until);
});
