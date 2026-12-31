import { describe, expect, test } from "bun:test";
import { nextBlock, openBlocks, type Block, type Who } from "../blocks";
import { cancelMyBooking, listMyBookings } from "../my-bookings";
import { createDirectBookings } from "../direct-booking";
import { bookPicked, holdPicked } from "../guest-booking";
import { createHoldBudget } from "../hold-budget";
import { createRateLimiter } from "../rate-limit";
import { siteLimits } from "../site-limits";
import { calendarsUnlessBlocked, handoversUnlessBlocked, importsUnlessBlocked, meetingsUnlessBlocked, passesUnlessBlocked } from "../while-blocked";
import { textOnDisk } from "./database-fixtures";
import { CARLA, setupHandover } from "./handover-fixtures";
import { ANNA, BEN, MIN, T, annaContact, tmpPath } from "./meeting-fixtures";

const SECOND = 1_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const LIMITS = siteLimits({});
const MALLORY = { kind: "account", id: "https://issuer.test#mallory" } as const;
const OFFICE = { kind: "address", id: "203.0.113.9" } as const;

const at = (path: string, clock: { now: number }, knowsAddresses = true, settings: Record<string, string> = {}) =>
  openBlocks(path, { contact: () => "help@tap.test", knowsAddresses: () => knowsAddresses, now: () => clock.now, limits: siteLimits(settings) });
const setup = (knowsAddresses = true, settings: Record<string, string> = {}) => {
  const [path, clock] = [tmpPath(`blocks-${crypto.randomUUID()}`), { now: T }];
  return { path, clock, blocks: at(path, clock, knowsAddresses, settings) };
};

describe("how long a block is", () => {
  /** The lengths when somebody is too fast again the moment the last one is over. */
  const lengths = (who: Who, times: number): number[] => {
    const run = Array.from({ length: times }).reduce<Block[]>((done) => {
      const last = done.at(-1);
      return [...done, nextBlock(who, last, last?.until ?? T, LIMITS)];
    }, []);
    return run.map((b, i) => ((b.until ?? 0) - (run[i - 1]?.until ?? T)) / SECOND);
  };

  test("doubles from 30 seconds to 7 days, and to one hour for an internet address", () => {
    expect(lengths(MALLORY, 17)).toEqual([30, 60, 120, 240, 480, 960, 1_920, 3_840, 7_680, 15_360, 30_720, 61_440, 122_880, 245_760, 491_520, 604_800, 604_800]);
    expect(lengths(OFFICE, 9)).toEqual([30, 60, 120, 240, 480, 960, 1_920, 3_600, 3_600]);
  });

  test("asking again while blocked changes nothing", () => {
    const { blocks, clock } = setup();
    blocks.tooFast(MALLORY);
    for (let i = 0; i < 29; i += 1) {
      clock.now += SECOND;
      expect(blocks.tooFast(MALLORY)).toContain(`for the next ${29 - i} second`);
    }
    clock.now += SECOND;
    expect(blocks.why(MALLORY)).toBeNull();
    expect(blocks.tooFast(MALLORY)).toContain("for the next 1 minute;");
  });

  test("starts from the beginning after a quiet week, or a quiet hour for an address", () => {
    for (const [who, quiet] of [[MALLORY, 7 * DAY], [OFFICE, HOUR]] as const) {
      const first = nextBlock(who, undefined, T, LIMITS);
      const over = first.until ?? 0;
      expect(nextBlock(who, first, over + quiet - 1, LIMITS).count).toBe(2);
      expect(nextBlock(who, first, over + quiet, LIMITS).count).toBe(1);
    }
  });
});

test("a block is still there after a restart and in another process, and ends by itself", () => {
  const { path, clock, blocks } = setup();
  const other = at(path, clock);
  expect(other.why(MALLORY)).toBeNull();
  blocks.tooFast(MALLORY);
  expect(other.why(MALLORY)).toContain("30 seconds");
  expect(at(path, clock).why(MALLORY)).toContain("30 seconds");
  clock.now += 30 * SECOND;
  expect(at(path, clock).why(MALLORY)).toBeNull();
});

test("an internet address is not kept longer than its count needs", () => {
  const { path, clock, blocks } = setup();
  blocks.tooFast(OFFICE);
  blocks.tooFast(MALLORY);
  clock.now += 30 * SECOND + HOUR - 1;
  blocks.sweep();
  expect(textOnDisk(path)).toContain(OFFICE.id);
  clock.now += 1;
  blocks.sweep();
  expect(textOnDisk(path)).not.toContain(OFFICE.id);
  expect(textOnDisk(path)).toContain(MALLORY.id);
  clock.now += 7 * DAY;
  blocks.sweep();
  expect(textOnDisk(path)).not.toContain(MALLORY.id);
});

test("where every visitor seems to have one address, none is blocked and none is written down", () => {
  const { path, blocks } = setup(false);
  blocks.tooFast(MALLORY);
  expect(blocks.tooFast(OFFICE)).toBeNull();
  expect(blocks.why(OFFICE)).toBeNull();
  expect(textOnDisk(path)).not.toContain(OFFICE.id);
});

test("by hand: for some days or until it is lifted, with a note that nobody else reads", () => {
  const { blocks, clock } = setup();
  blocks.block(MALLORY.id, T + 3 * DAY, "phishing");
  expect(blocks.why(MALLORY)).toContain("UTC; write to help@tap.test if that is a mistake.");
  expect(blocks.why(MALLORY)).not.toContain("phishing");
  expect(blocks.list()).toMatchObject([{ id: MALLORY.id, note: "phishing" }]);
  expect(blocks.unblock(MALLORY.id)).toBe(true);
  expect(blocks.unblock(MALLORY.id)).toBe(false);
  blocks.block(MALLORY.id, null, "");
  clock.now += 1_000 * DAY;
  blocks.sweep();
  expect(blocks.why(MALLORY)).toBe("Your account cannot book or set anything up here; write to help@tap.test if that is a mistake.");
  expect(blocks.tooFast(MALLORY)).toBe(blocks.why(MALLORY));
});

describe("too many holds in an hour", () => {
  const budgetWith = (knowsAddresses: boolean, settings: Record<string, string> = {}, anybodySignsUp = false) => {
    const f = setup(knowsAddresses, settings);
    return { ...f, budget: createHoldBudget({ anybodySignsUp: () => anybodySignsUp, blocks: f.blocks, now: () => f.clock.now }) };
  };
  const anna = { account: ANNA, address: OFFICE.id };
  const visitor = { account: null, address: OFFICE.id };
  type Asked = Parameters<ReturnType<typeof createHoldBudget>["ask"]>[0];
  const allowed = (budget: ReturnType<typeof createHoldBudget>, who: Asked) => Array.from({ length: 25 }, () => budget.ask(who)).filter((v) => v === "allowed").length;

  test("block an account for 30 seconds, then it has a full hour's worth again, and the next block is a minute", () => {
    const { budget, clock } = budgetWith(true);
    expect(allowed(budget, anna)).toBe(20);
    expect(budget.blocked(anna)).toContain("30 seconds");
    clock.now += 30 * SECOND;
    expect(budget.blocked(anna)).toBeNull();
    expect(allowed(budget, anna)).toBe(20);
    expect(budget.blocked(anna)).toContain("1 minute;");
  });

  test("block a visitor's address, and nobody there who has an account", () => {
    const { budget } = budgetWith(true);
    expect(allowed(budget, visitor)).toBe(20);
    expect(budget.blocked(visitor)).toContain("nobody can book from there without an account");
    expect(budget.blocked(anna)).toBeNull();
    expect(budget.ask({ account: null, address: "198.51.100.1" })).toBe("allowed");
  });

  test("block an address for accounts too where anybody signs up with whatever they type", () => {
    const { budget } = budgetWith(true, {}, true);
    const accounts = Array.from({ length: 41 }, (_, i) => ({ account: `${ANNA}-${i}`, address: OFFICE.id }));
    expect(accounts.map((a) => budget.ask(a)).filter((v) => v === "allowed")).toHaveLength(40);
    expect(budget.blocked(anna)).not.toBeNull();
  });

  test("are waited out for the hour where addresses are not known, or blocks are turned off", () => {
    for (const { budget, clock } of [budgetWith(false), budgetWith(true, { LIMIT_BLOCK_FIRST_SECONDS: "none" })]) {
      expect(allowed(budget, visitor)).toBe(20);
      expect(budget.blocked(visitor)).toBeNull();
      clock.now += 30 * MIN;
      expect(budget.ask(visitor)).toBe("wait");
      clock.now += 30 * MIN;
      expect(budget.ask(visitor)).toBe("allowed");
    }
  });
});

describe("a blocked account", () => {
  /** Everything a site does, as the live files put it together. */
  function setupSite() {
    const f = setupHandover();
    const blocks = at(tmpPath(`blocks-${crypto.randomUUID()}`), f.clock);
    const budget = createHoldBudget({ anybodySignsUp: () => false, blocks, now: () => f.clock.now });
    const calendars = calendarsUnlessBlocked(blocks, f.calendars);
    const deps = { ...f, budget, holdBudget: budget, notify: async () => {}, meetings: f.service, bookingBase: null, now: () => f.clock.now };
    return {
      ...f,
      ...{ blocks, budget, deps, calendars },
      // Put together with the bare service, so that `noRoomFor` alone is what stops a takeover.
      bare: { ...f.handovers },
      handovers: handoversUnlessBlocked(blocks, f.handovers),
      meetings: meetingsUnlessBlocked(blocks, f.service, createRateLimiter({ limit: LIMITS.requestsPerHour, windowMs: HOUR, now: () => f.clock.now })),
      passes: passesUnlessBlocked(blocks, f.passes),
      direct: createDirectBookings(deps),
    };
  }
  const slot = (n: number) => T + n * 60 * MIN;
  const REFUSED = { ok: false, error: expect.stringContaining("Your account cannot book or set anything up here") };

  test("cannot hold, book, create, bring over, ask, take a calendar over or make a link for one, on the site and through an assistant", async () => {
    const s = setupSite();
    const guest = { account: ANNA, address: "local" };
    const held = await holdPicked({ ...s.deps, canSignIn: true }, guest, ["court"], slot(1), slot(2));
    if (!held.ok) throw new Error(held.error);
    const { code } = await s.offer("cinema", BEN);
    const pass = s.passes.create({ owner: BEN, calendarId: "court", from: slot(0), to: slot(48) });
    if (!pass.ok) throw new Error(pass.error);
    const { token } = pass.value;
    [ANNA, BEN].forEach((account) => s.blocks.block(account, null, ""));

    const nobody = async (): Promise<never> => {
      throw new Error("the import was asked");
    };
    const imports = importsUnlessBlocked(s.blocks, { preview: nobody, create: nobody } as unknown as Parameters<typeof importsUnlessBlocked>[1]);
    const input = { source: { kind: "text", text: "" } } as unknown as Parameters<typeof imports.preview>[1];
    const refusals = [
      holdPicked({ ...s.deps, canSignIn: true }, guest, ["court"], slot(3), slot(4)),
      // Their own calendar has no budget, and still a blocked owner books nothing.
      holdPicked({ ...s.deps, canSignIn: true }, { account: BEN, address: "local" }, ["court"], slot(3), slot(4)),
      bookPicked(s.deps, guest, "court", { holdId: held.value.holdId, filled: { name: "Anna" }, seen: { amountCents: 0, currency: "EUR" } }),
      s.direct.hold({ account: ANNA, address: "local" }, { calendarId: "court", names: [], start: slot(3), agreedCents: null }),
      s.direct.book(ANNA, { holdId: held.value.holdId, name: "Anna", email: null, agreedCents: 0 }),
      s.passes.hold({ token, caller: ANNA, start: slot(5) }),
      s.passes.book({ token, caller: ANNA, holdId: held.value.holdId, bookedBy: "Anna" }),
      s.meetings.request({ calendarId: "court", requester: ANNA, contact: annaContact, start: slot(3), end: slot(4) }),
      s.calendars.create(ANNA, { name: "New", timezone: "UTC", slotMinutes: 60, week: {} }),
      imports.preview(ANNA, input),
      imports.create(ANNA, input),
      s.handovers.take(code, ANNA),
      s.handovers.offer(BEN, "court"),
    ];
    for (const refusal of await Promise.all(refusals)) expect(refusal).toMatchObject(REFUSED);
    expect(s.registry.ownerOf("cinema")).toBe(BEN);

    s.blocks.unblock(ANNA);
    expect(await s.handovers.take(code, ANNA)).toMatchObject({ ok: true });
  });

  test("whose block begins in the middle of taking a calendar over does not get it", async () => {
    const f = setupHandover();
    const blocks = at(tmpPath(`blocks-${crypto.randomUUID()}`), f.clock);
    const { createHandovers } = await import("../handover-service");
    const handovers = createHandovers({ ...f.deps, noRoomFor: calendarsUnlessBlocked(blocks, f.calendars).noRoomFor });
    const { code } = await f.offer("cinema", BEN);
    blocks.block(CARLA, null, "");
    expect(await handovers.take(code, CARLA)).toMatchObject(REFUSED);
    expect(f.registry.ownerOf("cinema")).toBe(BEN);
  });

  test("still sees and cancels what they booked, and gives back what they hold", async () => {
    const s = setupSite();
    s.registry.register({ id: "desk", name: "Desk", slotMinutes: 60, timezone: "UTC", owner: BEN });
    s.state.resources.set("desk", { id: "desk", parentId: null, name: "Desk", capacity: 1, bufferAfter: null });
    const hold = async (n: number) => {
      const held = await s.direct.hold({ account: ANNA, address: "local" }, { calendarId: "desk", names: [], start: slot(n), agreedCents: null });
      if (!held.ok) throw new Error(held.error);
      return held.value.holdId;
    };
    expect(await s.direct.book(ANNA, { holdId: await hold(1), name: "Anna", email: null, agreedCents: 0 })).toMatchObject({ ok: true });
    const open = await hold(3);
    s.blocks.block(ANNA, null, "");
    expect(await s.direct.release(ANNA, open)).toMatchObject({ ok: true });
    const mine = await listMyBookings(s.deps, ANNA);
    if (!mine.ok) throw new Error(mine.error);
    expect(mine.value).toHaveLength(1);
    expect(await cancelMyBooking(s.deps, ANNA, mine.value[0]?.id ?? "")).toMatchObject({ ok: true });
  });

  test("comes from too many requests in an hour too, however they are sent", async () => {
    const s = setupSite();
    const answers: string[] = [];
    for (let i = 0; i < 31; i += 1) {
      const asked = await s.meetings.request({ calendarId: "nowhere", requester: ANNA, contact: annaContact, start: slot(1), end: slot(2) });
      answers.push(asked.ok ? "" : asked.error);
    }
    expect(answers.filter((a) => a.includes("for the next 30 seconds"))).toHaveLength(1);
    expect(s.budget.blocked({ account: ANNA, address: null })).not.toBeNull();
    s.clock.now += 30 * SECOND;
    expect(await s.meetings.request({ calendarId: "nowhere", requester: ANNA, contact: annaContact, start: slot(1), end: slot(2) })).not.toMatchObject({ error: expect.stringContaining("for the next") });
  });
});
