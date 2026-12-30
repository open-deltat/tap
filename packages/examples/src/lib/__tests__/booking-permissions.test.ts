import { describe, expect, test } from "bun:test";
import { commitHold, holdSlot, openTime } from "../bookable-service";
import { DEFAULT_RULES, type BookingRules } from "../booking-rules";
import { cancelMyBooking, listMyBookings } from "../my-bookings";
import { cancelOwnedBooking, getOwnedCalendar, setOwnedBookingRules } from "../owned-calendar-service";
import { call, connect, endpoint } from "./mcp-fixtures";
import { ANNA, BEN, MIN, NOW, OWNER, T, setupMeetings } from "./meeting-fixtures";
import { STRANGER } from "./pass-fixtures";

// Who may do what on a calendar, as a table: every person, through the site and through an assistant
// that is signed in as them. "cal1" belongs to the owner, needs an email address and has a question
// everybody has to answer. Anna has booked it, and answered "Chess".

const PEOPLE = {
  visitor: { account: null, assistant: null },
  guest: { account: STRANGER, assistant: "stranger" },
  "who booked": { account: ANNA, assistant: "anna" },
  owner: { account: OWNER, assistant: "owner" },
  "owner of another calendar": { account: BEN, assistant: "ben" },
} as const;
type Who = keyof typeof PEOPLE;

const HOUR = 60 * MIN;
const CLUB = { id: "q_club", kind: "short_text", label: "Your club", required: true } as const;
const RULES: BookingRules = { ...DEFAULT_RULES, email: "required", questions: [CLUB] };
const ANSWERS = { q_club: "Go" };
const FREE = T + 5 * HOUR;
const iso = (ms: number) => new Date(ms).toISOString();

async function setup(rules: Partial<BookingRules> = {}, bookingMode: "instant" | "request" | "soon" = "instant") {
  const contactFor = async () => ({ name: "Somebody", email: "somebody@example.com", emailVerified: true });
  const { deps, meetings } = endpoint({ contactFor });
  const { registry, dt, details, openHolds, requests, cancelling, payments, mail, now, service, notices } = meetings;
  registry.updateOwned("cal1", OWNER, { requireLoginToBook: false, bookingMode: "instant", rules: { ...RULES, ...rules } });
  const site = { dt, registry, details, openHolds, requests, cancelling, payments, mail, now, meetings: service, notify: async (n: (typeof notices)[number]) => void notices.push(n) };
  const hold = async (account: string | null, start: number) => {
    const held = await holdSlot(site, "cal1", start, start + 30 * MIN, account);
    return held.ok ? held.value.holdId : null;
  };
  const book = async (account: string | null, holdId: string, answers: unknown, email: string | null) =>
    (await commitHold(site, "cal1", holdId, "Somebody", email, account, answers)).ok;
  const annasHold = (await hold(ANNA, T)) ?? "";
  const booked = await commitHold(site, "cal1", annasHold, "Anna", "anna@example.com", ANNA, { q_club: "Chess" });
  if (!booked.ok) throw new Error(booked.error);
  registry.updateOwned("cal1", OWNER, { bookingMode });
  return { deps, meetings, site, hold, book, annasBooking: booked.value.bookingId };
}
type World = Awaited<ReturnType<typeof setup>>;

/** Both ways in for one thing: as the site does it for an account, and as an assistant does it for a person. */
interface Act {
  readonly site: (w: World, account: string | null) => Promise<boolean>;
  readonly assistant: (w: World, tool: (name: string, args?: Record<string, unknown>) => Promise<{ isError: boolean; body: Record<string, unknown> }>) => Promise<boolean>;
}
const said = (value: unknown, word: string) => JSON.stringify(value).includes(word);

const ACTS = {
  "see the free times": {
    site: async ({ site }, account) => (await openTime(site, "cal1", NOW, T + 24 * HOUR, account)).spans.length > 0,
    assistant: async (_, tool) => said((await tool("find_free_times", { calendar_id: "cal1", day: "2036-01-06" })).body, iso(FREE)),
  },
  "hold a time": {
    site: async ({ hold }, account) => (await hold(account, FREE)) !== null,
    assistant: async (_, tool) => !(await tool("hold_time", { calendar_id: "cal1", start: iso(FREE) })).isError,
  },
  "book without answering": {
    site: async ({ hold, book }, account) => book(account, (await hold(account, FREE)) ?? "", {}, null),
    assistant: async (_, tool) => {
      const { hold_id } = (await tool("hold_time", { calendar_id: "cal1", start: iso(FREE) })).body;
      return !(await tool("book_held_time", { hold_id, expected_price_cents: 0 })).isError;
    },
  },
  "book with every answer": {
    site: async ({ hold, book }, account) => book(account, (await hold(account, FREE)) ?? "", ANSWERS, "a@example.com"),
    assistant: async (_, tool) => {
      const { hold_id } = (await tool("hold_time", { calendar_id: "cal1", start: iso(FREE) })).body;
      return !(await tool("book_held_time", { hold_id, expected_price_cents: 0, answers: ANSWERS })).isError;
    },
  },
  "book what Anna holds": {
    site: async ({ hold, book }, account) => book(account, (await hold(ANNA, FREE)) ?? "", ANSWERS, "a@example.com"),
    assistant: async ({ hold }, tool) => !(await tool("book_held_time", { hold_id: await hold(ANNA, FREE), expected_price_cents: 0, answers: ANSWERS })).isError,
  },
  "read Anna's answer": {
    site: async ({ site }, account) =>
      account !== null && said([await getOwnedCalendar(site, { id: "cal1", owner: account }), await listMyBookings(site, account)], "Chess"),
    assistant: async (_, tool) => said([await tool("my_bookings"), await tool("list_bookings", { calendar_id: "cal1", day: "2036-01-06" })], "Chess"),
  },
  "cancel Anna's booking": {
    site: async ({ site, annasBooking }, account) =>
      account !== null &&
      ((await cancelMyBooking(site, account, annasBooking)).ok || (await cancelOwnedBooking(site, { id: "cal1", owner: account, bookingId: annasBooking })).ok),
    assistant: async ({ annasBooking }, tool) =>
      !(await tool("cancel_my_booking", { booking_id: annasBooking })).isError || !(await tool("cancel_booking", { calendar_id: "cal1", booking_id: annasBooking })).isError,
  },
  "read the rules with the owner's settings": {
    site: async ({ meetings }, account) => account !== null && said(await meetings.calendars.list(account), CLUB.label),
    assistant: async (_, tool) => said((await tool("list_my_calendars")).body, CLUB.label),
  },
  "change the rules": {
    site: async ({ site }, account) => account !== null && (await setOwnedBookingRules(site, { id: "cal1", owner: account, change: { bookingsPerDay: 7 } })).ok,
    assistant: async (_, tool) => !(await tool("update_calendar", { calendar_id: "cal1", booking_rules: { bookingsPerDay: 7 } })).isError,
  },
} satisfies Record<string, Act>;

const everybody: readonly Who[] = ["visitor", "guest", "who booked", "owner", "owner of another calendar"];
const MAY: Record<keyof typeof ACTS, readonly Who[]> = {
  "see the free times": everybody,
  "hold a time": everybody,
  "book without answering": ["owner"],
  "book with every answer": everybody,
  "book what Anna holds": ["who booked"],
  "read Anna's answer": ["who booked", "owner"],
  "cancel Anna's booking": ["who booked", "owner"],
  "read the rules with the owner's settings": ["owner"],
  "change the rules": ["owner"],
};

const actNames = Object.keys(ACTS) as (keyof typeof ACTS)[];

describe.each(actNames)("%s", (what) => {
  test.each(everybody)("%s, on the site", async (who) => {
    const world = await setup();
    const { account } = PEOPLE[who];
    expect(await ACTS[what].site(world, account)).toBe(MAY[what].includes(who));
    expect(world.meetings.registry.get("cal1")?.rules.bookingsPerDay).toBe(what === "change the rules" && who === "owner" ? 7 : null);
  });

  test.each(everybody.filter((who) => who !== "visitor"))("%s, through an assistant", async (who) => {
    const world = await setup();
    const client = await connect(world.deps, PEOPLE[who].assistant ?? "");
    expect(await ACTS[what].assistant(world, (name, args = {}) => call(client, name, args))).toBe(MAY[what].includes(who));
    expect(world.meetings.registry.get("cal1")?.rules.bookingsPerDay).toBe(what === "change the rules" && who === "owner" ? 7 : null);
  });
});

describe("the rule for cancelling", () => {
  const cancels = async (rules: Partial<BookingRules>, now: number = NOW) => {
    const world = await setup(rules);
    world.meetings.clock.now = now;
    const { site, annasBooking } = world;
    const [mine] = await listMyBookings(site, ANNA).then((l) => (l.ok ? l.value : []));
    const guest = await cancelMyBooking(site, ANNA, annasBooking);
    const owner = guest.ok ? null : (await cancelOwnedBooking(site, { id: "cal1", owner: OWNER, bookingId: annasBooking })).ok;
    return { shown: mine?.canCancel, guest: guest.ok, owner };
  };

  test("holds for the guest and never for the owner, to the minute", async () => {
    expect(await cancels({ cancel: { kind: "never" } })).toEqual({ shown: false, guest: false, owner: true });
    const until = { cancel: { kind: "until", hours: 2 } } as const;
    expect(await cancels(until, T - 2 * HOUR - MIN)).toEqual({ shown: true, guest: true, owner: null });
    expect(await cancels(until, T - 2 * HOUR + MIN)).toEqual({ shown: false, guest: false, owner: true });
  });

  test("is the one the time was booked under, whatever the owner sets later", async () => {
    const later = async (then: BookingRules["cancel"], after: BookingRules["cancel"]) => {
      const { site, annasBooking } = await setup({ cancel: then });
      await setOwnedBookingRules(site, { id: "cal1", owner: OWNER, change: { cancel: after } });
      return (await cancelMyBooking(site, ANNA, annasBooking)).ok;
    };
    expect(await later({ kind: "always" }, { kind: "never" })).toBe(true);
    expect(await later({ kind: "never" }, { kind: "always" })).toBe(false);
  });
});

describe("an owner who approves", () => {
  const asks = { start: iso(FREE), end: iso(FREE + 30 * MIN), calendar_id: "cal1" };

  test("nobody but the owner holds, on the site or through an assistant", async () => {
    for (const who of everybody) {
      const world = await setup({}, "request");
      const { account, assistant } = PEOPLE[who];
      const held = (await world.hold(account, FREE)) !== null;
      const byAssistant = assistant !== null && !(await call(await connect(world.deps, assistant), "hold_time", { calendar_id: "cal1", start: iso(FREE + HOUR) })).isError;
      expect({ who, held, byAssistant }).toEqual({ who, held: who === "owner", byAssistant: who === "owner" });
    }
  });

  test("a request without the answers names what is missing, and the owner alone reads the answers of one that has them", async () => {
    const { deps, meetings } = await setup({}, "request");
    const [guest, owner, other] = await Promise.all([connect(deps, "stranger"), connect(deps, "owner"), connect(deps, "ben")]);
    const refused = await call(guest, "request_meeting", asks);
    expect(refused).toMatchObject({ isError: true, body: { missing: [{ field: "q_club", question: { written_by_owner: "Your club", type: "short_text", required: true } }] } });
    expect(meetings.notices).toEqual([]);

    expect((await call(guest, "request_meeting", { ...asks, answers: ANSWERS })).isError).toBe(false);
    expect(JSON.stringify(meetings.notices)).not.toContain('Go"');
    const listed = await call(owner, "list_meeting_requests", { calendar_id: "cal1" });
    expect(listed.body).toMatchObject({ requests: [{ written_by_requester: { answers: [{ question: "Your club", answer: "Go" }] } }] });
    expect((await call(other, "list_meeting_requests", { calendar_id: "cal1" })).isError).toBe(true);

    const [asked] = meetings.registry.get("cal1") ? (listed.body.requests as { request_id: string }[]) : [];
    expect((await call(other, "approve_meeting_request", { request_id: asked?.request_id })).isError).toBe(true);
    expect((await call(owner, "approve_meeting_request", { request_id: asked?.request_id })).isError).toBe(false);
    const bookings = await call(owner, "list_bookings", { calendar_id: "cal1", day: "2036-01-06" });
    expect(JSON.stringify(bookings.body)).toContain('"answer":"Go"');
  });

  test("only for what starts soon: that is asked for, the rest is booked, and find_free_times says which", async () => {
    // Asked about at 08:00; within 26 hours is until 10:00 on Sunday.
    const { deps, meetings } = await setup({ askWithinHours: 26 }, "soon");
    const guest = await connect(deps, "stranger");
    const free = (await call(guest, "find_free_times", { calendar_id: "cal1", day: "2036-01-06" })).body.times as { start: string; needs_approval?: boolean }[];
    const soon = iso(T - 30 * MIN);
    const later = iso(T + 30 * MIN);
    expect(free.find((t) => t.start === soon)).toMatchObject({ needs_approval: true });
    expect(free.find((t) => t.start === later)?.needs_approval ?? false).toBe(false);

    expect(await call(guest, "hold_time", { calendar_id: "cal1", start: soon })).toMatchObject({ isError: true });
    expect(meetings.state.placed).toHaveLength(1); // Anna's
    expect((await call(guest, "hold_time", { calendar_id: "cal1", start: later })).isError).toBe(false);
    expect((await call(guest, "request_meeting", { calendar_id: "cal1", start: soon, end: iso(T), answers: ANSWERS })).isError).toBe(false);
    expect(await call(guest, "request_meeting", { calendar_id: "cal1", start: iso(FREE), end: iso(FREE + 30 * MIN), answers: ANSWERS })).toMatchObject({ isError: true });
  });
});

test("answers are gone from a request once it is decided, and from everything when the person is erased", async () => {
  const { registry, service, store, details } = setupMeetings({ mode: "request" });
  registry.updateOwned("cal1", OWNER, { rules: RULES });
  const contact = { name: "Ben", email: "ben@example.com", emailVerified: true };
  const ask = async (start: number) => {
    const asked = await service.request({ calendarId: "cal1", requester: BEN, contact, start, end: start + 30 * MIN, answers: ANSWERS });
    if (!asked.ok) throw new Error(asked.error);
    return asked.value.id;
  };
  const [first, second] = [await ask(FREE), await ask(FREE + HOUR)];
  expect((await service.approve({ requestId: first, owner: OWNER })).ok).toBe(true);
  const kept = async () => ({
    requests: [first, second].map((id) => store.get(id)?.answers?.map((a) => a.answer)),
    booking: (await details.forCalendar("cal1")).filter((d) => d.account === BEN).flatMap((d) => d.answers?.map((a) => a.answer)),
  });
  expect(await kept()).toEqual({ requests: [[], ["Go"]], booking: ["Go"] });
  store.erase(contact.email);
  await details.erase({ email: contact.email });
  expect(await kept()).toEqual({ requests: [undefined, undefined], booking: [] });
});

describe("who holds a pass", () => {
  /** A calendar as strict as it gets, and a pass for it. */
  const strict = async () => {
    const world = await setup({}, "request");
    const strictest = { ahead: { kind: "days", days: 90 }, noticeMinutes: 90 * 1_440, bookingsPerPerson: 1, bookingsPerDay: 1, bookingsPerWeek: 1, cancel: { kind: "never" } } as const;
    if (!(await setOwnedBookingRules(world.site, { id: "cal1", owner: OWNER, change: strictest })).ok) throw new Error("the rules were refused");
    const made = world.meetings.passes.create({ owner: OWNER, calendarId: "cal1", from: T, to: T + 8 * HOUR });
    if (!made.ok) throw new Error(made.error);
    return { ...world, pass: made.value.token };
  };

  test("has the owner's yes: approval, notice and limits do not stop it, the questions and the cancel rule stay", async () => {
    const { deps, site, pass } = await strict();
    const holder = await connect(deps, "stranger");
    expect(await call(holder, "find_times_with_pass", { pass })).toMatchObject({ isError: false, body: { asks_for: { email: "required", questions: [{ id: "q_club" }] } } });
    const held = await call(holder, "hold_with_pass", { pass, start: iso(FREE) });
    expect(held).toMatchObject({ isError: false, body: { cancelling: expect.stringContaining("cannot cancel this yourself") } });
    const { hold_id } = held.body;
    expect(await call(holder, "book_with_pass", { pass, hold_id })).toMatchObject({ isError: true, body: { missing: [{ field: "q_club" }] } });
    const booked = await call(holder, "book_with_pass", { pass, hold_id, answers: ANSWERS });
    expect(booked.isError).toBe(false);
    expect((await cancelMyBooking(site, STRANGER, String(booked.body.booking_id))).ok).toBe(false);
    expect((await cancelOwnedBooking(site, { id: "cal1", owner: OWNER, bookingId: String(booked.body.booking_id) })).ok).toBe(true);
  });

  test("gets nothing else with it, and nobody else gets anything once it is theirs", async () => {
    const { deps, pass } = await strict();
    const [holder, other] = await Promise.all([connect(deps, "stranger"), connect(deps, "ben")]);
    expect((await call(holder, "hold_with_pass", { pass, start: iso(FREE) })).isError).toBe(false);
    for (const [name, args] of [
      ["find_times_with_pass", { pass }],
      ["hold_with_pass", { pass, start: iso(FREE + HOUR) }],
    ] as const) expect((await call(other, name, args)).isError).toBe(true);
    expect(JSON.stringify([await call(holder, "my_bookings", {}), await call(holder, "find_times_with_pass", { pass })])).not.toContain("Chess");
    expect((await call(holder, "update_calendar", { calendar_id: "cal1", booking_rules: { bookingsPerDay: 9 } })).isError).toBe(true);
    expect((await call(holder, "hold_time", { calendar_id: "cal1", start: iso(FREE) })).isError).toBe(true);
  });
});
