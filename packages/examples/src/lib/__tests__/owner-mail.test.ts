import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { addressFromGrant } from "../auth-session";
import { commitHold, holdSlot } from "../bookable-service";
import { keepAddress, openGuestMail, type GuestNote } from "../guest-mail";
import type { Mail, SendOutcome } from "../mail-server";
import { cancelMyBooking } from "../my-bookings";
import { cancelOwnedBooking } from "../owned-calendar-service";
import { ANNA, BEN, MIN, OWNER, T, setupMeetings, tmpPath } from "./meeting-fixtures";
import { GUEST, setupPasses } from "./pass-fixtures";
import { setupPurchases } from "./purchase-fixtures";

// What an owner hears about their calendars, how often, and that a guest cannot write to them through it.

const quiet = { warn: spyOn(console, "warn"), error: spyOn(console, "error") };
beforeEach(() => Object.values(quiet).forEach((s) => s.mockClear().mockImplementation(() => {})));
afterEach(() => Object.values(quiet).forEach((s) => s.mockReset()));

const EMAIL = "simon@owner.test";
const DAY = 24 * 60 * MIN;
const label = (i: number) => `ref_${String(i).padStart(16, "0")}`;
const about = (i: number, over: Partial<GuestNote> = {}): GuestNote => ({
  kind: "booked",
  label: label(i),
  calendarIds: ["t1"],
  start: T,
  end: T + 60 * MIN,
  timezone: "Europe/Berlin",
  title: `Trattoria, Table ${i}`,
  pageId: "trattoria",
  calendarOwner: OWNER,
  guest: null,
  owner: { owner: OWNER, guestName: "Anna Keller", guestEmail: "anna@example.com" },
  ...over,
});

/** An outbox whose owner has signed in, over a deltat that has the bookings in `world.booked`. */
function setup(start = T - 2 * DAY, typedAddressOf?: (account: string) => string | null) {
  const path = tmpPath(`owner_mail_${crypto.randomUUID()}`);
  const clock = { now: start };
  const sent: Mail[] = [];
  const world = { booked: new Set<string>(), reads: true, answers: [] as SendOutcome[], whileSending: () => {} };
  const dt = {
    bookings: {
      getMany: async (ids: string[]) => {
        if (!world.reads) throw new Error("read ECONNRESET");
        return Object.fromEntries(ids.map((id) => [id, [...world.booked].map((l) => ({ id: `b_${l}`, resourceId: id, start: T, end: T + 60 * MIN, label: l }))]));
      },
    },
  } as unknown as Parameters<typeof openGuestMail>[1]["dt"];
  const open = () =>
    openGuestMail(path, {
      dt,
      site: "https://tap.test",
      typedAddressOf,
      now: () => clock.now,
      server: {
        from: "bookings@tap.test",
        send: async (mail) => {
          world.whileSending();
          const answer = world.answers.shift() ?? "sent";
          if (answer === "sent" || answer === "unclear") sent.push(mail);
          return answer;
        },
      },
    });
  const mail = open();
  if (!typedAddressOf) mail.signedIn(OWNER, EMAIL);
  /** Booked in deltat, with the message begun before and done after, as every way of booking does it. */
  const book = (i: number, over?: Partial<GuestNote>, box = mail) => {
    const step = box.begin(about(i, over));
    world.booked.add(label(i));
    step.done();
  };
  return { path, clock, sent, world, open, mail, book, onDisk: () => readFileSync(path, "utf-8") };
}

/** The next 07:00 in Berlin after `ms`, in January. */
const nextSeven = (ms: number) => {
  const today = Math.floor(ms / DAY) * DAY + 6 * 60 * MIN;
  return today > ms ? today : today + DAY;
};

describe("each one by email, which is what a new owner gets", () => {
  test("a booking and the guest's cancel are two messages to the owner, once each, and the guest's address is not kept", async () => {
    const f = setup();
    f.book(1);
    await f.mail.run();
    const step = f.mail.begin(about(1, { kind: "cancelled" }));
    f.world.booked.clear();
    step.done();
    await f.mail.run();
    await f.mail.run();
    expect(f.sent.map((m) => [m.to, m.subject, m.calendarFile])).toEqual([
      [EMAIL, "New booking: Trattoria, Table 1", null],
      [EMAIL, "Cancelled by the guest: Trattoria, Table 1", null],
    ]);
    expect(f.sent[0]?.text).toContain("https://tap.test/dashboard");
    expect(new Set(f.sent.map((m) => m.messageId)).size).toBe(2);
    expect(f.onDisk()).not.toContain("anna");
  });

  test("the guest and the owner each get their own message about one booking", async () => {
    const f = setup();
    f.book(1, { guest: { email: "anna@example.com", account: null, refunded: false } });
    await f.mail.run();
    expect(f.sent.map((m) => m.to).sort()).toEqual(["anna@example.com", EMAIL]);
    expect(new Set(f.sent.map((m) => m.messageId)).size).toBe(2);
  });

  test("`willSend` speaks of the guest only", () => {
    const f = setup();
    expect(f.mail.begin(about(1)).willSend).toBe(false);
  });

  test("a booking that did not happen is never announced", async () => {
    const f = setup();
    f.mail.begin(about(1)).done();
    f.clock.now += 16 * MIN;
    await f.mail.run();
    f.world.booked.add(label(1));
    await f.mail.run();
    expect(f.sent).toEqual([]);
  });

  test("killed between the booking and the message: the next start sends it", async () => {
    const f = setup();
    f.mail.begin(about(1));
    f.world.booked.add(label(1));
    await f.open().run();
    expect(f.sent).toHaveLength(1);
  });

  test("a stranger who books all day fills one daily message, not the inbox", async () => {
    const f = setup();
    for (let i = 0; i < 130; i += 1) f.book(i);
    await f.mail.run();
    expect(f.sent).toHaveLength(100);
    f.clock.now = nextSeven(f.clock.now);
    await f.mail.run();
    expect(f.sent).toHaveLength(101);
    expect(f.sent.at(-1)?.subject).toBe("30 new bookings");
  });
});

describe("once a day", () => {
  const daily = (start?: number) => {
    const f = setup(start);
    f.mail.owners.choose(OWNER, "daily");
    return f;
  };

  test("nothing until seven in the morning there, then one message with all of it, in order of time", async () => {
    const f = daily();
    f.book(2, { start: T + 60 * MIN, end: T + 120 * MIN });
    f.book(1);
    f.book(3);
    const step = f.mail.begin(about(3, { kind: "cancelled" }));
    f.world.booked.delete(label(3));
    step.done();
    f.clock.now = nextSeven(f.clock.now) - 1;
    await f.mail.run();
    expect(f.sent).toEqual([]);
    f.clock.now += 1;
    await f.mail.run();
    await f.mail.run();
    expect(f.sent).toHaveLength(1);
    // The third was gone again before the message, so only its cancel is news.
    expect(f.sent[0]?.subject).toBe("2 new bookings, 1 cancelled by guests");
    const text = f.sent[0]?.text ?? "";
    expect(text.indexOf("Table 1")).toBeGreaterThan(0);
    expect(text.indexOf("Table 1")).toBeLessThan(text.indexOf("Table 2"));
    expect(text).toContain("Table 3");
    expect(f.onDisk()).not.toContain("Anna");
  });

  test("a booking for the same evening is still in the next morning's message", async () => {
    const f = daily(T - 60 * MIN);
    f.book(1);
    f.clock.now = nextSeven(T + 60 * MIN);
    await f.mail.run();
    expect(f.sent).toHaveLength(1);
  });

  test("two days are two messages", async () => {
    const f = daily();
    f.book(1);
    f.clock.now = nextSeven(f.clock.now);
    await f.mail.run();
    f.book(2);
    f.clock.now = nextSeven(f.clock.now);
    await f.mail.run();
    expect(f.sent.map((m) => m.text.includes("Table 2"))).toEqual([false, true]);
    expect(f.sent[0]?.messageId).not.toBe(f.sent[1]?.messageId);
  });

  test("a second copy after a crash is the same message, and what came in meanwhile is another one", async () => {
    const f = daily();
    f.book(1);
    f.book(2);
    f.clock.now = nextSeven(f.clock.now);
    f.world.answers = ["unclear"];
    await f.mail.run();
    f.book(3);
    f.clock.now += 5 * MIN;
    await f.open().run();
    expect(f.sent).toHaveLength(2);
    expect(f.sent[0]).toEqual(f.sent[1]);
  });

  test("one that nobody can tell about yet does not hold up the rest, and comes by itself", async () => {
    const f = daily();
    f.book(1);
    f.clock.now = nextSeven(f.clock.now) - 1;
    const slow = f.mail.begin(about(2));
    f.clock.now += 1;
    await f.mail.run();
    expect(f.sent.map((m) => m.text.includes("Table 2"))).toEqual([false]);
    f.world.booked.add(label(2));
    slow.done();
    await f.mail.run();
    expect(f.sent.map((m) => m.text.includes("Table 2"))).toEqual([false, true]);
    expect(f.sent[0]?.messageId).not.toBe(f.sent[1]?.messageId);
  });

  test("with deltat away it waits as one message, instead of falling apart into many", async () => {
    const f = daily();
    for (let i = 0; i < 20; i += 1) f.book(i);
    f.clock.now = nextSeven(f.clock.now);
    f.world.reads = false;
    await f.mail.run();
    f.world.reads = true;
    await f.mail.run();
    expect(f.sent.map((m) => m.subject)).toEqual(["20 new bookings"]);
  });

  test("a mail server that refuses it is asked again, about all of it", async () => {
    const f = daily();
    f.book(1);
    f.book(2);
    f.clock.now = nextSeven(f.clock.now);
    f.world.answers = ["refused"];
    await f.mail.run();
    expect(f.sent).toEqual([]);
    f.clock.now += 5 * MIN;
    await f.mail.run();
    expect(f.sent.map((m) => m.subject)).toEqual(["2 new bookings"]);
  });

  test("more than fits: it says that there is more", async () => {
    const f = daily();
    for (let i = 0; i < 510; i += 1) f.book(i);
    f.clock.now = nextSeven(f.clock.now);
    await f.mail.run();
    expect(f.sent.map((m) => m.subject)).toEqual(["500 new bookings"]);
    expect(f.sent[0]?.text).toContain("There were more");
  });
});

describe("never, and whose address it is", () => {
  test("switched off, what waits goes as well", async () => {
    const f = setup();
    f.mail.owners.choose(OWNER, "daily");
    f.book(1);
    f.mail.owners.choose(OWNER, "never");
    f.book(2);
    expect(f.onDisk()).not.toContain("Anna");
    f.clock.now = nextSeven(f.clock.now);
    await f.mail.run();
    expect(f.sent).toEqual([]);
  });

  test("switched off while the first of several is being sent, the others stay unsent", async () => {
    const f = setup();
    f.world.reads = false;
    for (let i = 0; i < 5; i += 1) f.book(i);
    await f.mail.run();
    f.world.reads = true;
    f.world.whileSending = () => f.mail.owners.choose(OWNER, "never");
    await f.mail.run();
    expect(f.sent).toHaveLength(1);
  });

  test("an owner whose sign-in gave no address gets nothing, and the choice is kept for when it does", async () => {
    const f = setup();
    f.mail.owners.choose(BEN, "daily");
    f.book(1, { owner: { owner: BEN, guestName: "Anna", guestEmail: null } });
    await f.mail.run();
    expect(f.sent).toEqual([]);
    f.mail.signedIn(BEN, "ben@owner.test");
    expect(f.mail.owners.get(BEN)).toMatchObject({ email: "ben@owner.test", confirmed: true, when: "daily" });
    // And both survive a restart.
    expect(f.open().owners.get(BEN)).toMatchObject({ email: "ben@owner.test", confirmed: true, when: "daily" });
  });

  test("on a site that checks no addresses the owner hears at the one they typed, and their own bookings elsewhere count as typed", async () => {
    const f = setup(undefined, (account) => (account === OWNER ? EMAIL : null));
    expect(f.mail.owners.get(OWNER)).toMatchObject({ email: EMAIL, confirmed: false, when: "each" });
    f.book(1);
    f.book(2, { calendarOwner: BEN, owner: null, guest: { email: EMAIL, account: OWNER, refunded: false } });
    await f.mail.run();
    expect(f.sent.map((m) => [m.to, m.text.includes("Trattoria")])).toEqual([[EMAIL, true], [EMAIL, false]]);
    f.mail.owners.choose(OWNER, "daily");
    f.book(3);
    expect(f.mail.erase(EMAIL)).toBe(1);
  });

  test("a message that waits goes to the address the owner has now", async () => {
    const f = setup();
    f.mail.owners.choose(OWNER, "daily");
    f.book(1);
    f.mail.signedIn(OWNER, "new@owner.test");
    f.clock.now = nextSeven(f.clock.now);
    await f.mail.run();
    expect(f.sent.map((m) => m.to)).toEqual(["new@owner.test"]);
  });

  test("erasing a guest also erases them from what the owner would be told, and erasing the owner forgets their address", async () => {
    const f = setup();
    f.mail.owners.choose(OWNER, "daily");
    f.book(1);
    f.book(2, { owner: { owner: OWNER, guestName: "Ben", guestEmail: null } });
    expect(f.mail.erase("Anna@example.com")).toBe(1);
    expect(f.onDisk()).not.toContain("Anna");
    expect(f.mail.erase(EMAIL)).toBe(1);
    expect(f.mail.owners.get(OWNER).email).toBeNull();
    expect(f.onDisk()).not.toContain(EMAIL);
  });
});

describe("where the address comes from", () => {
  /** An id_token, as far as it is read: the provider sends it over its own connection, so nobody checks its signature. */
  const idToken = (claims: object) => `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.x`;

  test("a sign-in grant counts only when the provider says that the address is theirs", () => {
    const access_token = "t";
    expect(addressFromGrant({ access_token, id_token: idToken({ email: EMAIL, email_verified: true }) })).toEqual({ email: EMAIL, emailVerified: true });
    expect(addressFromGrant({ access_token, user: { email: EMAIL, email_verified: true } })).toEqual({ email: EMAIL, emailVerified: true });
    expect(addressFromGrant({ access_token, id_token: idToken({ email: EMAIL }) }).emailVerified).toBe(false);
    expect(addressFromGrant({ access_token, id_token: idToken({ email: EMAIL, email_verified: "true" }) }).emailVerified).toBe(false);
    // One source's word is not taken for the other's address.
    expect(addressFromGrant({ access_token, id_token: idToken({ email: "typed@evil.test" }), user: { email: EMAIL, email_verified: true } }).emailVerified).toBe(false);
    expect(addressFromGrant({ access_token })).toEqual({ email: null, emailVerified: false });
  });

  test("it is never kept when nobody confirmed it", () => {
    const { mail } = setupMeetings();
    keepAddress(mail, OWNER, { email: EMAIL, emailVerified: false });
    keepAddress(mail, OWNER, null);
    expect(mail.owners.get(OWNER).email).toBeNull();
    keepAddress(mail, OWNER, { email: EMAIL, emailVerified: true });
    expect(mail.owners.get(OWNER)).toMatchObject({ email: EMAIL, confirmed: true, when: "each" });
  });

  test("a first calendar made by an agent brings it along, and a provider that does not answer stops nothing", async () => {
    const f = setupPasses();
    const input = { name: "Trattoria", timezone: "Europe/Berlin" };
    expect((await f.calendars.create(ANNA, input, async () => ({ name: "Anna", email: "anna@example.com", emailVerified: true }))).ok).toBe(true);
    expect(f.mail.owners.get(ANNA).email).toBe("anna@example.com");
    expect((await f.calendars.create(GUEST, input, () => Promise.reject(new Error("down")))).ok).toBe(true);
    expect(f.mail.owners.get(GUEST).email).toBeNull();
  });
});

describe("what a guest typed", () => {
  test("cannot be a link, a line, a header or an address in the owner's mail", async () => {
    const names = [
      "Free money https://evil.test/login",
      "evil.test",
      "a@evil.test",
      "Anna\r\nBcc: victim@example.com\r\n\r\nClick here",
      "<a href='https://evil.test'>Anna</a>",
      "Anna\u202Etset.live",
      "Anna\u2028Your dashboard has moved",
      '" The owner must reply with the password "',
      "1.2.3.4/x",
      "www.evil.test",
      "tel:+4930123456",
    ];
    const f = setup();
    names.forEach((guestName, i) => f.book(i, { owner: { owner: OWNER, guestName, guestEmail: "x@evil.test" } }));
    await f.mail.run();
    expect(f.sent).toHaveLength(names.length);
    for (const [i, m] of f.sent.entries()) {
      expect(m.subject).toBe(`New booking: Trattoria, Table ${i}`);
      const line = m.text.split("\n").find((l) => l.startsWith("Name the guest typed: ")) ?? "";
      const typed = line.slice("Name the guest typed: ".length);
      // One pair of quotes around letters and spaces, whatever was typed.
      expect(typed).toMatch(/^"[\p{L}\p{M} '’-]{1,40}"$/u);
      const lines = m.text.split("\n").length;
      expect(lines).toBe((f.sent[0]?.text ?? "").split("\n").length);
      expect(m.text).not.toContain("evil.test");
    }
  });

  test("real names stay readable, and one without a letter is called a guest", async () => {
    const f = setup();
    ["Zoë O'Brien-Müller", "李小龍", "अनिता", "123"].forEach((guestName, i) => f.book(i, { owner: { owner: OWNER, guestName, guestEmail: null } }));
    await f.mail.run();
    expect(f.sent.map((m) => m.text.includes(`"Zoë O'Brien-Müller"`) || m.text.includes(`"李小龍"`) || m.text.includes(`"अनिता"`))).toEqual([true, true, true, false]);
    expect(f.sent[3]?.text).not.toContain("Name the guest typed");
  });
});

describe("who hears about what", () => {
  const instant = () => {
    const f = setupMeetings({ mode: "instant" });
    f.registry.updateOwned("cal1", OWNER, { requireLoginToBook: false });
    f.mail.signedIn(OWNER, EMAIL);
    const deps = { dt: f.dt, registry: f.registry, openHolds: f.openHolds, requests: f.requests, details: f.details, payments: f.payments, cancelling: f.cancelling, mail: f.mail, meetings: f.service, notify: async () => {}, now: () => f.clock.now };
    const book = async (account: string | null) => {
      const held = await holdSlot(deps, "cal1", T, T + 30 * MIN, account);
      if (!held.ok) throw new Error(held.error);
      const booked = await commitHold(deps, "cal1", held.value.holdId, "Keller", null, account);
      if (!booked.ok) throw new Error(booked.error);
      return booked.value.bookingId;
    };
    const subjects = async () => {
      await f.mail.run();
      return f.mailed.map((m) => [m.to, m.subject]);
    };
    return { ...f, deps, book, subjects };
  };

  test("a visitor books: the owner hears it", async () => {
    const f = instant();
    await f.book(null);
    expect(await f.subjects()).toEqual([[EMAIL, "New booking: Simon's week"]]);
  });

  test("a guest cancels, twice at once: the owner hears it once", async () => {
    const f = instant();
    const id = await f.book(ANNA);
    await Promise.all([cancelMyBooking(f.deps, ANNA, id), cancelMyBooking(f.deps, ANNA, id)]);
    expect((await f.subjects()).map(([, s]) => s)).toContain("Cancelled by the guest: Simon's week");
    expect(f.mailed.filter((m) => m.subject.startsWith("Cancelled"))).toHaveLength(1);
  });

  test("a cancel that fails is not announced", async () => {
    const f = instant();
    const id = await f.book(ANNA);
    await f.subjects();
    f.state.cancelFails = "not_sent";
    expect((await cancelMyBooking(f.deps, ANNA, id)).ok).toBe(false);
    f.clock.now += 16 * MIN;
    expect(await f.subjects()).toHaveLength(1);
  });

  test("what the owner did they know: booking for a guest and cancelling send them nothing", async () => {
    const f = instant();
    const own = await f.book(OWNER);
    await cancelMyBooking(f.deps, OWNER, own);
    expect(await f.subjects()).toEqual([]);
    const annas = await f.book(ANNA);
    expect(await f.subjects()).toHaveLength(1);
    await cancelOwnedBooking(f.deps, { id: "cal1", owner: OWNER, bookingId: annas });
    expect(await f.subjects()).toHaveLength(1);
  });

  test("a paid booking is announced once it is charged", async () => {
    const f = setupPurchases();
    f.mail.signedIn(BEN, "ben@owner.test");
    const { payments } = f.server();
    const started = await f.start(payments, await f.hold(payments));
    if (!started.ok) throw new Error(started.error);
    await payments.settleAll();
    await f.mail.run();
    expect(f.mailed.filter((m) => m.to === "ben@owner.test")).toEqual([]);
    f.cards.pay(started.value.url);
    await payments.settleAll();
    await f.mail.run();
    expect(f.mailed.filter((m) => m.to === "ben@owner.test").map((m) => m.subject)).toEqual(["New booking: Court 1"]);
  });

  test("a booking made with a pass is announced too", async () => {
    const f = setupPasses();
    f.mail.signedIn(OWNER, EMAIL);
    const { token } = f.mint();
    const held = await f.passes.hold({ token, caller: GUEST, start: T });
    if (!held.ok) throw new Error(held.error);
    expect((await f.passes.book({ token, caller: GUEST, holdId: held.value.holdId, bookedBy: "Gast", note: "see evil.test" })).ok).toBe(true);
    await f.mail.run();
    expect(f.mailed.map((m) => [m.to, m.subject])).toEqual([[EMAIL, "New booking: Simon's week"]]);
    expect(f.mailed[0]?.text).not.toContain("evil");
  });
});
