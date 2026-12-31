import { afterEach, beforeEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { commitHold, holdSlot } from "../bookable-service";
import { openGuestMail, type GuestNote } from "../guest-mail";
import type { Mail, SendOutcome } from "../mail-server";
import { cancelOwnedBooking } from "../owned-calendar-service";
import { textOnDisk } from "./database-fixtures";
import { ANNA, MIN, OWNER, T, annaContact, setupMeetings, tmpPath } from "./meeting-fixtures";
import { MANY_WRITES_MS, dieEverywhere, setupPurchases } from "./purchase-fixtures";

setDefaultTimeout(MANY_WRITES_MS);

// What a guest hears, and what they never hear twice or wrongly.

const quiet = { warn: spyOn(console, "warn"), error: spyOn(console, "error") };
beforeEach(() => Object.values(quiet).forEach((s) => s.mockClear().mockImplementation(() => {})));
afterEach(() => Object.values(quiet).forEach((s) => s.mockReset()));

const LABEL = "ref_0123456789abcdef";
const EMAIL = "anna@example.com";
const note: GuestNote = {
  ...{ kind: "booked", label: LABEL, calendarIds: ["t1", "t2"], start: T, end: T + 60 * MIN, timezone: "Europe/Berlin" },
  ...{ title: "Trattoria, Table 1, Table 2", pageId: "trattoria", calendarOwner: OWNER },
  guest: { email: EMAIL, account: ANNA, refunded: false },
  owner: null,
};

/** An outbox over a file, a deltat that has what the test says, and a mail server that answers what it says. */
function setup() {
  const path = tmpPath(`outbox_${crypto.randomUUID()}`);
  const clock = { now: T - 24 * 60 * MIN };
  const sent: Mail[] = [];
  const world = { booked: [] as string[], labels: [LABEL], reads: true, answers: [] as SendOutcome[], asked: 0, whileSending: () => {} };
  const dt = {
    bookings: {
      getMany: async (ids: string[]) => {
        if (!world.reads) throw new Error("read ECONNRESET");
        return Object.fromEntries(ids.map((id) => [id, world.booked.includes(id) ? world.labels.map((label) => ({ id: `b_${id}`, resourceId: id, start: T, end: T + 60 * MIN, label })) : []]));
      },
    },
  } as unknown as Parameters<typeof openGuestMail>[1]["dt"];
  const open = () =>
    openGuestMail(path, {
      dt,
      site: "https://tap.test",
      now: () => clock.now,
      server: {
        from: "bookings@tap.test",
        send: async (mail) => {
          world.asked += 1;
          world.whileSending();
          const answer = world.answers.shift() ?? "sent";
          if (answer !== "unreachable" && answer !== "refused") sent.push(mail);
          return answer;
        },
      },
    });
  const onDisk = () => textOnDisk(path);
  return { path, clock, sent, world, open, onDisk };
}

describe("a message is only sent for what happened", () => {
  test("booked: sent once, and then nobody's address is kept", async () => {
    const f = setup();
    const mail = f.open();
    const step = mail.begin(note);
    expect(step.willSend).toBe(true);
    // The booking is on its way: nothing goes out, however often the timer runs.
    await mail.run();
    expect(f.sent).toEqual([]);
    f.world.booked = ["t1", "t2"];
    step.done();
    await mail.run();
    await mail.run();
    expect(f.sent).toHaveLength(1);
    expect(f.onDisk()).not.toContain("anna@");
  });

  test("a refused booking sends nothing, and its address goes after a while", async () => {
    const f = setup();
    const mail = f.open();
    mail.begin(note).done();
    await mail.run();
    f.clock.now += 16 * MIN;
    await mail.run();
    expect(f.sent).toEqual([]);
    expect(f.onDisk()).not.toContain("anna@");
  });

  test("half a group is never confirmed, and half a cancel never announced", async () => {
    const f = setup();
    const mail = f.open();
    f.world.booked = ["t1"];
    mail.begin(note).done();
    mail.begin({ ...note, kind: "cancelled" }).done();
    f.clock.now += 60 * MIN;
    await mail.run();
    expect(f.sent).toEqual([]);
    f.world.booked = [];
    await mail.run();
    expect(f.sent.map((m) => m.calendarFile?.method)).toEqual(["CANCEL"]);
  });

  test("a cancel that did not happen is not announced", async () => {
    const f = setup();
    f.world.booked = ["t1", "t2"];
    const mail = f.open();
    mail.begin({ ...note, kind: "cancelled" }).done();
    f.clock.now += 16 * MIN;
    await mail.run();
    f.world.booked = [];
    await mail.run();
    expect(f.sent).toEqual([]);
  });

  test("while deltat cannot be read it waits", async () => {
    const f = setup();
    f.world.booked = ["t1", "t2"];
    f.world.reads = false;
    const mail = f.open();
    mail.begin(note).done();
    f.clock.now += 60 * MIN;
    await mail.run();
    expect(f.sent).toEqual([]);
    f.world.reads = true;
    await mail.run();
    expect(f.sent).toHaveLength(1);
  });
});

describe("crashes and mail servers", () => {
  test("killed between the booking and the message: the next start sends it", async () => {
    const f = setup();
    f.open().begin(note);
    f.world.booked = ["t1", "t2"];
    await f.open().run();
    expect(f.sent).toHaveLength(1);
  });

  test("killed while sending: one more copy with the same id, never a third", async () => {
    const f = setup();
    f.world.booked = ["t1", "t2"];
    f.open().begin(note);
    f.world.whileSending = () => {
      throw new Error("the server is gone");
    };
    for (let i = 0; i < 4; i += 1) await f.open().run().catch(() => {});
    expect(f.world.asked).toBe(2);
    expect(f.onDisk()).not.toContain("anna@");
  });

  test("a connection that broke while sending: two copies at most, and they look the same", async () => {
    const f = setup();
    f.world.booked = ["t1", "t2"];
    f.world.answers = ["unclear", "unclear", "unclear"];
    const mail = f.open();
    mail.begin(note).done();
    for (let i = 0; i < 5; i += 1) {
      await mail.run();
      f.clock.now += 2 * MIN;
    }
    expect(f.sent).toHaveLength(2);
    expect(f.sent[0]).toEqual(f.sent[1]);
  });

  test("a mail server that is down is asked once a minute, for all messages, and nothing is lost", async () => {
    const f = setup();
    f.world.booked = ["t1", "t2"];
    f.world.answers = Array.from({ length: 10 }, () => "unreachable" as const);
    const mail = f.open();
    mail.begin(note).done();
    for (let i = 0; i < 60; i += 1) {
      await mail.run();
      f.clock.now += 10_000;
    }
    expect(f.world.asked).toBe(10);
    f.clock.now += MIN;
    await mail.run();
    expect(f.sent).toHaveLength(1);
  });

  test("a refusal is tried again with longer and longer waits, then given up", async () => {
    const f = setup();
    f.world.booked = ["t1", "t2"];
    f.world.answers = Array.from({ length: 1_000 }, () => "refused" as const);
    const mail = f.open();
    f.clock.now = T - 5 * 24 * 60 * MIN;
    mail.begin(note).done();
    for (let i = 0; i < 3 * 24 * 60; i += 1) {
      await mail.run();
      f.clock.now += MIN;
    }
    expect(f.world.asked).toBeGreaterThan(5);
    expect(f.world.asked).toBeLessThan(20);
    expect(f.onDisk()).not.toContain("anna@");
  });

  test("a file that cannot be read is put aside, and the site still starts", () => {
    const f = setup();
    writeFileSync(f.path, '{"rows": [{"id"');
    expect(f.open().begin(note).willSend).toBe(true);
    expect(readFileSync(`${f.path}.unreadable`, "utf-8")).toContain("rows");
  });

  test("a disk that cannot be written stops the message, not the booking", () => {
    const f = setup();
    const mail = openGuestMail("/dev/null/outbox.json", { dt: { bookings: {} } as never, site: null, server: { from: "a@b.c", send: async () => "sent" } });
    expect(mail.begin(note).willSend).toBe(false);
    expect(f.sent).toEqual([]);
  });
});

describe("whose address it is", () => {
  test("without one nothing is written down", () => {
    const f = setup();
    expect(f.open().begin({ ...note, guest: null }).willSend).toBe(false);
  });

  /** How many of `times` go out, the i-th about the booking `of(i)`. */
  const goOut = (mail: ReturnType<ReturnType<typeof setup>["open"]>, times: number, of: (i: number) => Partial<GuestNote>) =>
    Array.from({ length: times }, (_, i) => mail.begin({ ...note, label: `ref_${crypto.randomUUID().slice(0, 16)}`, ...of(i) }).willSend).filter(Boolean).length;
  const typed = (email: string, account: string | null = null) => ({ email, account, refunded: false });

  test("one address gets ten confirmations a day, however it is written, and whoever it belongs to every cancellation", () => {
    const mail = setup().open();
    const ways = ["ANNA@example.com", "anna+1@example.com", "Anna+cinema+2@Example.com", " anna@example.com"];
    expect(goOut(mail, 12, (i) => ({ guest: typed(ways[i % ways.length] ?? "") }))).toBe(10);
    expect(goOut(mail, 12, () => ({ kind: "cancelled", guest: typed(EMAIL) }))).toBe(10);
    expect(goOut(mail, 1, () => ({ guest: typed("ben@example.com") }))).toBe(1);
    mail.signedIn(ANNA, EMAIL);
    expect(goOut(mail, 12, () => ({ kind: "cancelled" }))).toBe(12);
  });

  test("a Gmail inbox is one inbox, wherever the dots are, and dots elsewhere make another one", () => {
    const mail = setup().open();
    const ways = ["annakeller@gmail.com", "anna.keller@gmail.com", "A.n.n.a.keller+x@googlemail.com", "annakeller@googlemail.com"];
    expect(goOut(mail, 40, (i) => ({ calendarOwner: `o#${i}`, guest: typed(ways[i % ways.length] ?? "") }))).toBe(10);
    expect(goOut(mail, 1, () => ({ guest: typed("anna.keller@example.com") }))).toBe(1);
    expect(goOut(mail, 10, () => ({ guest: typed("annakeller@example.com") }))).toBe(10);
  });

  test("one account writes to twenty typed addresses a day, but an owner to everybody who phones", () => {
    const mail = setup().open();
    expect(goOut(mail, 50, (i) => ({ guest: typed(`p${i}@example.com`, ANNA) }))).toBe(20);
    expect(goOut(mail, 40, (i) => ({ guest: typed(`q${i}@example.com`, OWNER) }))).toBe(30);
  });

  test("the calendars of one owner write to 50 a day, and when they are all cancelled, to 1,000", () => {
    const f = setup();
    const mail = f.open();
    const from = (kind: GuestNote["kind"]) => (i: number) => ({ kind, pageId: `calendar${i % 9}`, guest: typed(`p${i}@example.com`) });
    expect(goOut(mail, 60, from("booked"))).toBe(50);
    expect(goOut(mail, 1_010, from("cancelled"))).toBe(1_000);
    expect(goOut(mail, 1, () => ({ calendarOwner: "https://issuer.test#other", guest: typed("a@example.com") }))).toBe(1);
  }, 30_000);

  test("a restart does not start the day over, and a day later everything is open again", () => {
    const f = setup();
    const anna = (i: number) => ({ guest: typed(`p${i}@example.com`, ANNA) });
    expect(goOut(f.open(), 15, anna)).toBe(15);
    expect(goOut(f.open(), 15, anna)).toBe(5);
    expect(goOut(f.open(), 40, (i) => ({ guest: typed(`q${i}@example.com`) }))).toBe(30);
    f.clock.now += 24 * 60 * MIN - 1;
    expect(goOut(f.open(), 1, anna)).toBe(0);
    f.clock.now += 1;
    expect(goOut(f.open(), 21, (i) => ({ guest: typed(`r${i}@example.com`, ANNA) }))).toBe(20);
  });

  test("what is refused for one limit does not count against another", () => {
    const mail = setup().open();
    expect(goOut(mail, 90, (i) => ({ guest: typed(`p${i}@example.com`, ANNA) }))).toBe(20);
    expect(goOut(mail, 90, (i) => ({ guest: typed(`q${i}@example.com`) }))).toBe(30);
    // The seventy that were refused above cost these addresses nothing.
    expect(goOut(mail, 10, () => ({ calendarOwner: "o#2", guest: typed("p89@example.com") }))).toBe(10);
  });

  test("once the 50 are used up a page can say so before anyone books, and the owner sees until when", () => {
    const f = setup();
    const mail = f.open();
    mail.signedIn(ANNA, EMAIL);
    const here = { calendarOwner: OWNER, pageId: "trattoria" };
    expect(goOut(mail, 49, (i) => ({ guest: typed(`p${i}@example.com`) }))).toBe(49);
    expect(mail.reach(here, null)).toEqual({ kind: "any" });
    expect(mail.owners.get(OWNER).guestsWaitUntil).toBeNull();
    f.clock.now += 60 * MIN;
    expect(goOut(mail, 1, () => ({ guest: typed("last@example.com") }))).toBe(1);
    expect(mail.reach(here, null)).toEqual({ kind: "only", email: null });
    expect(mail.reach(here, OWNER)).toEqual({ kind: "only", email: null });
    expect(mail.reach({ ...here, calendarOwner: "o#2" }, null)).toEqual({ kind: "any" });
    // The address a sign-in confirmed is no stranger's, so it still gets one.
    expect(mail.reach(here, ANNA)).toEqual({ kind: "only", email: EMAIL });
    expect(goOut(mail, 1, () => ({}))).toBe(1);
    expect(f.open().owners.get(OWNER).guestsWaitUntil).toBe(f.clock.now + 23 * 60 * MIN);
    f.clock.now += 23 * 60 * MIN;
    expect(mail.reach(here, null)).toEqual({ kind: "any" });
    expect(mail.owners.get(OWNER).guestsWaitUntil).toBeNull();
  });

  test("somebody whose own twenty are used up is told so too", () => {
    const mail = setup().open();
    expect(goOut(mail, 20, (i) => ({ calendarOwner: `o#${i}`, guest: typed(`p${i}@example.com`, ANNA) }))).toBe(20);
    expect(mail.reach({ calendarOwner: OWNER, pageId: "trattoria" }, ANNA)).toEqual({ kind: "only", email: null });
    expect(mail.reach({ calendarOwner: OWNER, pageId: "trattoria" }, null)).toEqual({ kind: "any" });
  });

  test("erased, also while it is being sent", async () => {
    const f = setup();
    f.world.booked = ["t1", "t2"];
    const mail = f.open();
    f.world.answers = ["unclear"];
    f.world.whileSending = () => void mail.erase(" Anna@Example.com ");
    mail.begin(note).done();
    await mail.run();
    f.clock.now += 5 * MIN;
    await mail.run();
    expect(f.sent).toHaveLength(1);
    expect(f.onDisk()).not.toContain("anna@");
  });

  test("erased while the one before it is being sent: it is not sent any more", async () => {
    const f = setup();
    f.world.booked = ["t1", "t2"];
    f.world.labels = [LABEL, "ref_other"];
    const mail = f.open();
    f.world.reads = false;
    mail.begin(note).done();
    mail.begin({ ...note, label: "ref_other", guest: typed("ben@example.com") }).done();
    await mail.run();
    f.world.reads = true;
    f.world.whileSending = () => void mail.erase("ben@example.com");
    await mail.run();
    expect(f.sent.map((m) => m.to)).toEqual([EMAIL]);
    expect(f.onDisk()).not.toContain("ben@");
  });

  test("erasing also forgets the address their sign-in confirmed", () => {
    const f = setup();
    const mail = f.open();
    mail.signedIn(ANNA, EMAIL);
    expect(f.onDisk()).toContain(EMAIL);
    mail.erase(EMAIL);
    expect(f.onDisk()).not.toContain(EMAIL);
  });

  test("erasing also forgets that anything was ever sent there", async () => {
    const f = setup();
    f.world.booked = ["t1", "t2"];
    const mail = f.open();
    mail.begin(note).done();
    await mail.run();
    expect(f.onDisk()).toContain("to booked ");
    mail.erase(` ${EMAIL.toUpperCase()}`);
    expect(f.onDisk()).not.toContain("to booked ");
  });
});

describe("what it says", () => {
  const EVIL = "ACCOUNT LOCKED evil.test/login, call +49 900 123456";

  test.each(["typed by a visitor", "typed by somebody signed in", "confirmed for somebody else"])("an address %s gets not a word of the owner's or the guest's", async (whose) => {
    const f = setup();
    const mail = f.open();
    mail.signedIn(ANNA, "anna@home.test");
    if (whose === "confirmed for somebody else") mail.signedIn(OWNER, "victim@example.com");
    const guest = { email: "victim@example.com", account: whose === "typed by a visitor" ? null : ANNA, refunded: true };
    f.world.booked = ["t1", "t2"];
    mail.begin({ ...note, title: EVIL, guest }).done();
    await mail.run();
    f.world.booked = [];
    mail.begin({ ...note, kind: "cancelled", title: EVIL, guest }).done();
    await mail.run();
    expect(f.sent.map((m) => m.subject)).toEqual(["Booked: Sun 6 Jan, 11:00", "Cancelled: Sun 6 Jan, 11:00"]);
    for (const m of f.sent) {
      expect(JSON.stringify(m)).not.toMatch(/evil|LOCKED|900|Trattoria|Table|Anna/);
      expect(m.text).toContain("Sun 6 Jan, 11:00 to 12:00 (Europe/Berlin)");
      expect(m.text).toContain("https://tap.test/b/trattoria");
      expect(m.calendarFile?.content).toContain("SUMMARY:Booking");
    }
  });

  test("the confirmation and the cancellation are about the same entry in the guest's calendar", async () => {
    const f = setup();
    f.world.booked = ["t1", "t2"];
    const mail = f.open();
    mail.signedIn(ANNA, "Anna@Example.com");
    mail.begin(note).done();
    await mail.run();
    f.world.booked = [];
    mail.begin({ ...note, kind: "cancelled", guest: { email: EMAIL, account: ANNA, refunded: true } }).done();
    await mail.run();
    const [booked, cancelled] = f.sent;
    // The subject is all that some people see, so it is ours too.
    expect(booked?.subject).toBe("Booked: Sun 6 Jan, 11:00");
    expect(booked?.text).toContain("Trattoria, Table 1, Table 2");
    expect(booked?.text).toContain("https://tap.test/dashboard/bookings");
    expect(booked?.calendarFile?.content).toContain("METHOD:PUBLISH");
    expect(cancelled?.subject).toBe("Cancelled: Sun 6 Jan, 11:00");
    expect(cancelled?.text).toContain("goes back to your card");
    const lines = (cancelled?.calendarFile?.content ?? "").split("\r\n");
    expect(lines).toEqual(expect.arrayContaining(["METHOD:CANCEL", "STATUS:CANCELLED", "SEQUENCE:1", `UID:${LABEL}@deltat`, "ORGANIZER:mailto:bookings@tap.test"]));
    expect(booked?.calendarFile?.content).toContain(`UID:${LABEL}@deltat`);
  });
});

describe("from booking to message", () => {
  const instant = () => {
    const f = setupMeetings({ mode: "instant" });
    f.registry.updateOwned("cal1", OWNER, { requireLoginToBook: false });
    const deps = { dt: f.dt, registry: f.registry, openHolds: f.openHolds, requests: f.requests, details: f.details, payments: f.payments, cancelling: f.cancelling, mail: f.mail, meetings: f.service, now: f.now };
    const book = async (email: string | null) => {
      const held = await holdSlot(deps, "cal1", T, T + 30 * MIN, null);
      if (!held.ok) throw new Error(held.error);
      return commitHold(deps, "cal1", held.value.holdId, "Buy pills at evil.test", email, null);
    };
    return { ...f, deps, book };
  };

  test("a visitor books and the owner cancels: two messages, and nothing the guest typed is in them", async () => {
    const f = instant();
    const booked = await f.book("anna@example.com");
    if (!booked.ok) throw new Error(booked.error);
    expect(booked.value).toMatchObject({ mailed: true, title: "Simon's week" });
    await f.mail.run();
    await cancelOwnedBooking(f.deps, { id: "cal1", owner: OWNER, bookingId: booked.value.bookingId });
    await f.mail.run();
    expect(f.mailed.map((m) => [m.to, m.subject])).toEqual([
      ["anna@example.com", "Booked: Sun 6 Jan, 11:00"],
      ["anna@example.com", "Cancelled: Sun 6 Jan, 11:00"],
    ]);
    expect(JSON.stringify(f.mailed)).not.toMatch(/evil|Simon/);
    for (const m of f.mailed) expect(m.calendarFile?.content).toContain(booked.value.calendarUid);
  });

  test("what was booked is named to whoever booked with their own address, not to a guest the owner booked for on the phone", async () => {
    const f = instant();
    f.mail.signedIn(ANNA, "keller@example.com");
    for (const account of [OWNER, "https://issuer.test#anna"]) {
      const start = account === OWNER ? T : T + 60 * MIN;
      const held = await holdSlot(f.deps, "cal1", start, start + 30 * MIN, account);
      if (!held.ok) throw new Error(held.error);
      await commitHold(f.deps, "cal1", held.value.holdId, "Keller", "keller@example.com", account);
    }
    await f.mail.run();
    expect(f.mailed.map((m) => [m.text.includes("/dashboard/bookings"), m.text.includes("Simon's week")])).toEqual([[false, false], [true, true]]);
  });

  test("a cancel goes to guests who booked, and not to strangers an owner entered after the 50 were used up", async () => {
    const f = instant();
    const enter = async (i: number, account: string | null) => {
      const start = T + i * 30 * MIN;
      const held = await holdSlot(f.deps, "cal1", start, start + 30 * MIN, account);
      if (!held.ok) throw new Error(held.error);
      const booked = await commitHold(f.deps, "cal1", held.value.holdId, "X", `p${i}@example.com`, account);
      if (!booked.ok) throw new Error(booked.error);
      return booked.value;
    };
    const told = await enter(0, OWNER);
    for (let i = 0; i < 49; i++) {
      f.mail.begin({ ...note, label: `ref_${i}`, calendarOwner: OWNER, guest: { email: `other${i}@example.com`, account: null, refunded: false } }).done();
    }
    const [stranger, guest] = [await enter(1, OWNER), await enter(2, null)];
    expect([told, stranger, guest].map((b) => b.mailed)).toEqual([true, false, false]);
    const cancelled = [];
    for (const b of [told, stranger, guest]) cancelled.push(await cancelOwnedBooking(f.deps, { id: "cal1", owner: OWNER, bookingId: b.bookingId }));
    expect(cancelled.map((c) => c.ok && c.value.guestIsMailed)).toEqual([true, false, true]);
    await f.mail.run();
    expect(f.mailed.filter((m) => m.subject.startsWith("Cancelled")).map((m) => m.to)).toEqual(["p0@example.com", "p2@example.com"]);
  });

  test("without an address the page is told that nothing is sent", async () => {
    const f = instant();
    expect(await f.book(null)).toMatchObject({ ok: true, value: { mailed: false } });
    await f.mail.run();
    expect(f.mailed).toEqual([]);
  });

  test("an answer that got lost is still confirmed once deltat shows the booking", async () => {
    const f = instant();
    f.state.commitReplyLost = true;
    expect((await f.book("anna@example.com")).ok).toBe(true);
    await f.mail.run();
    expect(f.mailed).toHaveLength(1);
  });

  test("an approved request is confirmed, a taken one is not", async () => {
    const f = setupMeetings();
    const asked = await f.ask();
    if (!asked.ok) throw new Error(asked.error);
    f.state.holdFails = true;
    await f.service.approve({ requestId: asked.value.id, owner: OWNER });
    await f.mail.run();
    expect(f.mailed).toEqual([]);
    f.state.holdFails = false;
    const again = await f.ask();
    if (!again.ok) throw new Error(again.error);
    await f.service.approve({ requestId: again.value.id, owner: OWNER });
    await f.mail.run();
    expect(f.mailed.map((m) => m.to)).toEqual([annaContact.email ?? ""]);
  });

  test("a paid booking, with the server dying at any step: a message exactly when it was charged", async () => {
    const seen: number[] = [];
    const ends = await dieEverywhere(async (f, kill) => {
      seen.push(0);
      const at = seen.length - 1;
      const count = f.mailed.push.bind(f.mailed);
      f.mailed.push = (...m) => {
        seen[at] = (seen[at] ?? 0) + m.length;
        return count(...m);
      };
      const { payments } = f.server(kill);
      const holdId = await f.hold(payments, ANNA);
      const started = await f.start(payments, holdId);
      if (started.ok) f.cards.pay(started.value.url);
      await payments.settleAll();
    });
    await Bun.sleep(20);
    expect(ends.length).toBeGreaterThan(15);
    ends.forEach((e, i) => expect({ at: e.at, when: e.when, mails: seen[i] }).toEqual({ at: e.at, when: e.when, mails: e.books.charged }));
  });

  test("a charge the bank refuses is never confirmed", async () => {
    const f = setupPurchases();
    const { payments } = f.server();
    f.cards.state.chargeRefused = true;
    const started = await f.start(payments, await f.hold(payments));
    if (started.ok) f.cards.pay(started.value.url);
    await payments.settleAll();
    await f.mail.run();
    expect(f.mailed).toEqual([]);
  });
});
