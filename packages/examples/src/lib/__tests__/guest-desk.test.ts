import { describe, expect, test } from "bun:test";
import { ulid } from "ulid";
import { createGuestDesk, guestAccount, type DeskDeps } from "../guest-desk";
import { createHoldBudget } from "../hold-budget";
import { cancelOwnedBooking } from "../owned-calendar-service";
import { MAX_LONG_ANSWER, MAX_QUESTIONS } from "../booking-questions";
import { DEFAULT_RULES } from "../booking-rules";
import { Ask, MAX_ASK_BYTES, readAnswer } from "../name-wire";
import { MIN, NOW, OWNER, T, noPayments, setupMeetings } from "./meeting-fixtures";

// What delt.at asks an owner's server, answered from its own calendars: a guest is an account there like
// any other, and every limit of the place holds for them.

const SITE = "https://delt.at";
const [GINA, HUGO] = ["g".repeat(43), "h".repeat(43)];
const seen = { amountCents: 0, currency: "EUR" };

function setup(over: Partial<DeskDeps> = {}) {
  const fixture = setupMeetings({ mode: "instant" });
  const { registry, state } = fixture;
  const add = (listing: boolean, change: Parameters<typeof registry.updateOwned>[2] = {}) => {
    const id = ulid();
    registry.register({ id, name: `Court ${id.slice(-4)}`, slotMinutes: 30, timezone: "UTC", owner: OWNER });
    registry.updateOwned(id, OWNER, { requireLoginToBook: false, ...(listing && { listing: { kind: "sport/tennis-court", place: "Bremen", lat: 53.1, lon: 8.8 } }), ...change });
    state.resources.set(id, { id, parentId: null, name: null, capacity: 1, bufferAfter: null });
    return id;
  };
  const deps: DeskDeps = {
    ...fixture,
    meetings: fixture.service,
    notify: async () => {},
    now: () => fixture.clock.now,
    siteName: () => "The Club",
    from: SITE,
    budget: createHoldBudget({ anybodySignsUp: () => false }),
    ...over,
  };
  const desk = { now: createGuestDesk(deps) };
  /** The answer as delt.at reads it. */
  const ask = async <A extends Ask>(question: A) => {
    // The fake deltat numbers its bookings; the real one makes ids like all others.
    const asked: Ask = JSON.parse(JSON.stringify(question).replace(/01KDQ0000000000000000000(\d\d)/g, (_, n) => `booking${Number(n)}`));
    const said = JSON.stringify(await desk.now.answer(asked)).replace(/booking(\d+)"/g, (_, n) => `01KDQ0000000000000000000${n.padStart(2, "0")}"`);
    const answer = readAnswer(question, JSON.parse(said), NOW);
    if (answer === undefined) throw new Error(`delt.at cannot read the answer to ${question.kind}`);
    return answer;
  };
  const hold = (id: string, i: number, guest = GINA) => ask({ kind: "hold", guest, ids: [id], start: T + i * 30 * MIN, end: T + (i + 1) * 30 * MIN } as const);
  const held = async (id: string, i: number, guest = GINA) => {
    const h = await hold(id, i, guest);
    if (!h.ok) throw new Error(h.error);
    return h.value.holdId;
  };
  const book = (id: string, holdId: string, guest = GINA) => ask({ kind: "book", guest, id, holdId, name: "Gina Guest", email: "gina@example.com", answers: {}, seen } as const);
  const restart = () => (desk.now = createGuestDesk(deps));
  return { ...fixture, deps, add, ask, hold, held, book, restart };
}

describe("what a guest sees", () => {
  test("only calendars that are listed are named, and any other opens for whoever has its link", async () => {
    const { add, ask } = setup();
    const [listed, unlisted] = [add(true), add(false)];
    const home = await ask({ kind: "home" });
    expect(home.site).toBe("The Club");
    expect(home.places.map((p) => p.id)).toEqual([listed]);
    expect(JSON.stringify(home)).not.toContain(unlisted);
    expect(await ask({ kind: "calendar", id: unlisted })).toMatchObject({ id: unlisted, through: "here" });
    expect(await ask({ kind: "calendar", id: ulid() })).toBeNull();
  });

  test("a calendar that is still moving over from an old one is not there, and nobody can hold it", async () => {
    const { add, ask, hold } = setup();
    const id = add(true, { underName: true, notOpenYet: "old calendar" });
    expect(await ask({ kind: "home" })).toMatchObject({ places: [] });
    expect(await ask({ kind: "calendar", id })).toBeNull();
    expect(await ask({ kind: "open", id })).toMatchObject({ spans: [] });
    expect(await hold(id, 0)).toMatchObject({ ok: false });
  });

  test("nothing about the owner, their settings or other people is in an answer", async () => {
    const { add, ask, held, book } = setup();
    const id = add(true);
    await book(id, await held(id, 0));
    const all = JSON.stringify([await ask({ kind: "home" }), await ask({ kind: "calendar", id }), await ask({ kind: "open", id }), await ask({ kind: "mine", guest: HUGO })]);
    for (const secret of [OWNER, "issuer.test", "Gina", "example.com", GINA, "manageKey"]) expect(all).not.toContain(secret);
  });

  test("one that is paid by card, or takes requests, says so, and holds nothing", async () => {
    const { add, ask, hold, state } = setup({ payments: { ...noPayments, takesPayment: () => true } });
    const paid = add(true, { priceCents: 900 });
    expect(await ask({ kind: "calendar", id: paid })).toMatchObject({ through: "card" });
    expect(await hold(paid, 0)).toMatchObject({ ok: false, error: expect.stringContaining("card") });
    const { add: other, ask: asked, hold: tried } = setup();
    const requests = other(true, { bookingMode: "request" });
    expect(await asked({ kind: "calendar", id: requests })).toMatchObject({ through: "requests" });
    expect((await tried(requests, 0)).ok).toBe(false);
    expect(state.placed).toEqual([]);
  });

  test("one where a person or room is picked says so, and holds neither it nor anybody on it", async () => {
    const { add, ask, hold, state, registry } = setup();
    const [id, ada] = [add(true), ulid()];
    registry.updateOwned(id, OWNER, { floor: { kind: "list", turnoverMinutes: 0, revision: 1, items: [{ id: ada, name: "Ada", people: 1, priceCents: null, week: null }] } });
    state.resources.set(ada, { id: ada, parentId: id, name: null, capacity: 1, bufferAfter: null });
    expect(await ask({ kind: "calendar", id })).toMatchObject({ id, through: "people" });
    for (const one of [id, ada]) expect(await hold(one, 0)).toMatchObject({ ok: false });
    expect(state.placed).toEqual([]);
  });
});

describe("holding and booking", () => {
  test("the booking belongs to the guest's own account, which is nobody else's", async () => {
    const { add, held, book, ask, details } = setup();
    const id = add(true);
    const booked = await book(id, await held(id, 0));
    if (booked.kind !== "booked") throw new Error("not booked");
    expect((await details.forAccount(guestAccount(SITE, GINA)))[0]).toMatchObject({ account: guestAccount(SITE, GINA), name: "Gina Guest", guestUntold: true });
    expect(await ask({ kind: "mine", guest: GINA })).toMatchObject({ ok: true, value: [{ id: booked.bookingId }] });
    expect(await ask({ kind: "mine", guest: HUGO })).toEqual({ ok: true, value: [] });
    expect(await ask({ kind: "cancel", guest: HUGO, bookingId: booked.bookingId })).toMatchObject({ ok: false });
    expect(await ask({ kind: "cancel", guest: GINA, bookingId: booked.bookingId })).toEqual({ ok: true, value: null });
    expect(await ask({ kind: "mine", guest: GINA })).toEqual({ ok: true, value: [] });
  });

  test("somebody else's hold cannot be booked, and the answer is the one for no hold at all", async () => {
    const { add, held, book } = setup();
    const id = add(true);
    const holdId = await held(id, 0);
    expect(await book(id, holdId, HUGO)).toEqual(await book(id, ulid(), HUGO));
    expect((await book(id, holdId)).kind).toBe("booked");
  });

  test("two open holds a guest, on all calendars together, and a budget of tries", async () => {
    const { add, hold } = setup({ budget: createHoldBudget({ anybodySignsUp: () => false }) });
    const [a, b] = [add(true), add(true)];
    expect([(await hold(a, 0)).ok, (await hold(b, 1)).ok, (await hold(a, 2)).ok, (await hold(a, 3, HUGO)).ok]).toEqual([true, true, false, true]);
  });

  test("the guest gets no message, and the owner still does", async () => {
    const { add, held, book, mail, mailed, deps, details } = setup();
    mail.signedIn(OWNER, "owner@example.com");
    mail.owners.choose(OWNER, "each");
    const id = add(true);
    const booked = await book(id, await held(id, 0));
    if (booked.kind !== "booked") throw new Error("not booked");
    await mail.run();
    expect(mailed.map((m) => m.to)).toEqual(["owner@example.com"]);
    const [row] = await details.forAccount(guestAccount(SITE, GINA));
    const cancelled = await cancelOwnedBooking(deps, { id, owner: OWNER, bookingId: row?.bookingId ?? "" });
    expect(cancelled).toMatchObject({ ok: true, value: { guestIsMailed: false } });
    await mail.run();
    expect(mailed.map((m) => m.to)).not.toContain("gina@example.com");
  });
});

describe("the owner's booking rules", () => {
  const people = { id: "q_people", kind: "number", label: "How many are you?", required: true, min: 1, max: 8 } as const;

  test("a guest sees what is asked and until when they can cancel, and nothing else about the rules", async () => {
    const { add, ask, hold } = setup();
    const id = add(true, { rules: { ...DEFAULT_RULES, email: "required", questions: [people], mostTogether: 3, bookingsPerPerson: 43, bookingsPerDay: 43, cancel: { kind: "until", hours: 5 } } });
    const calendar = await ask({ kind: "calendar", id });
    expect(calendar).toMatchObject({ asked: { email: "required", questions: [people] }, mostTogether: 3 });
    // With the colon, because a random id can have a 43 in it.
    expect(JSON.stringify(calendar)).not.toContain(":43");
    expect(await hold(id, 0)).toMatchObject({ ok: true, value: { cancel: { kind: "until", hours: 5 } } });
  });

  test("a missing answer is named, nothing is booked, and the same hold books once it is there", async () => {
    const { add, ask, held, book, details, state } = setup();
    const id = add(true, { rules: { ...DEFAULT_RULES, questions: [people] } });
    const holdId = await held(id, 0);
    expect(await book(id, holdId)).toMatchObject({ kind: "refused", fields: { q_people: expect.any(String) }, asked: { questions: [people] } });
    expect(state.bookings).toHaveLength(0);
    expect(await ask({ kind: "book", guest: GINA, id, holdId, name: "Gina Guest", email: null, answers: { q_people: 4 }, seen })).toMatchObject({ kind: "booked" });
    expect((await details.forAccount(guestAccount(SITE, GINA)))[0]).toMatchObject({ answers: [{ question: "How many are you?", answer: "4" }] });
  });

  test("a guest who may not cancel any more is told so, and cannot", async () => {
    const { add, ask, held, book, state } = setup();
    const id = add(true, { rules: { ...DEFAULT_RULES, cancel: { kind: "never" } } });
    const booked = await book(id, await held(id, 0));
    if (booked.kind !== "booked") throw new Error("not booked");
    expect(await ask({ kind: "mine", guest: GINA })).toMatchObject({ ok: true, value: [{ canCancel: false, cancel: { kind: "never" } }] });
    expect(await ask({ kind: "cancel", guest: GINA, bookingId: booked.bookingId })).toMatchObject({ ok: false });
    expect(state.bookings).toHaveLength(1);
  });

  test("a time that the owner approves is not offered and cannot be held, and later ones can", async () => {
    const { add, ask, hold } = setup();
    // T is 26 hours away.
    const id = add(true, { bookingMode: "soon", rules: { ...DEFAULT_RULES, askWithinHours: 27 } });
    expect(await ask({ kind: "open", id })).toMatchObject({ opening: { from: NOW + 27 * 60 * MIN } });
    expect(await hold(id, 0)).toMatchObject({ ok: false });
    expect(await hold(id, 2)).toMatchObject({ ok: true });
  });

  test("an example is not there for anybody who comes through the name, and nobody can hold it", async () => {
    const { registry, ask, hold } = setup();
    const id = ulid();
    registry.register({ id, name: "Made up", slotMinutes: 30, timezone: "UTC", owner: OWNER, example: true });
    registry.updateOwned(id, OWNER, { underName: true, requireLoginToBook: false });
    expect(await ask({ kind: "home" })).toMatchObject({ places: [] });
    expect(await ask({ kind: "calendar", id })).toBeNull();
    expect(await ask({ kind: "open", id })).toMatchObject({ spans: [], opening: { until: 0 } });
    expect(await hold(id, 0)).toMatchObject({ ok: false });
  });

  test("the longest answers there can be still fit into a question", () => {
    const answers = Object.fromEntries(Array.from({ length: MAX_QUESTIONS }, (_, i) => [`q_${String(i).padEnd(38, "x")}`, "\u0001".repeat(MAX_LONG_ANSWER)]));
    const asked = Ask.parse({ kind: "book", guest: GINA, id: ulid(), holdId: ulid(), name: "n".repeat(240), email: "e".repeat(254), answers, seen });
    expect(JSON.stringify({ v: 1, type: "ask", id: Number.MAX_SAFE_INTEGER, ask: asked }).length).toBeLessThan(MAX_ASK_BYTES);
  });
});

describe("a booking that delt.at asks about twice", () => {
  test("is made once, and both times the answer is that it is booked", async () => {
    const { add, held, book, state, restart } = setup();
    const id = add(true);
    const holdId = await held(id, 0);
    const both = await Promise.all([book(id, holdId), book(id, holdId)]);
    restart();
    const again = await book(id, holdId);
    expect(both[0]).toMatchObject({ kind: "booked" });
    expect([both[1], again]).toEqual([both[0], both[0]] as typeof both);
    expect(state.bookings).toHaveLength(1);
    expect((await book(id, holdId, HUGO)).kind).not.toBe("booked");
    const next = await held(id, 1);
    const [hers, his] = await Promise.all([book(id, next), book(id, next, HUGO)]);
    expect([hers.kind, his.kind]).toEqual(["booked", "refused"]);
  });

  test("when deltat's own answer was lost, the second question finds out", async () => {
    const { add, held, book, state } = setup();
    const id = add(true);
    const holdId = await held(id, 0);
    Object.assign(state, { commitNotSent: true, releaseFails: "reset", readsFail: true });
    expect(await book(id, holdId)).toEqual({ kind: "unclear" });
    Object.assign(state, { commitNotSent: false, releaseFails: null, readsFail: false });
    expect((await book(id, holdId)).kind).toBe("booked");
    expect(state.bookings).toHaveLength(1);
  });

  test("when the server died right after booking, the second question finds the booking, also later", async () => {
    const { deps, add, held, book, state, restart, openHolds } = setup();
    const id = add(true);
    const holdId = await held(id, 0);
    // It never got to note that the hold is used up.
    Object.assign(deps, { openHolds: { ...openHolds, close: () => {} } });
    restart();
    const lost = await book(id, holdId);
    Object.assign(deps, { openHolds });
    restart();
    expect(openHolds.get(holdId)).toBeDefined();
    expect(lost.kind).toBe("booked");
    expect(await book(id, holdId)).toEqual(lost);
    restart();
    expect(await book(id, holdId)).toEqual(lost);
    expect(state.bookings).toHaveLength(1);
  });

  test("a hold that simply ran out is a plain no", async () => {
    const { add, held, book, state } = setup();
    const id = add(true);
    const holdId = await held(id, 0);
    state.commitFails = true;
    expect(await book(id, holdId)).toMatchObject({ kind: "refused" });
    expect(await book(id, holdId)).toMatchObject({ kind: "refused" });
  });
});

