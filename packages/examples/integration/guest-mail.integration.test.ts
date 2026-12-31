/**
 * Live-server suite for messages to guests and owners: whether a message goes out is decided by reading deltat,
 * so it has to be true for the real one, also after a calendar was deleted. Gated on
 * DELTAT_INTEGRATION_PORT like the suites beside it.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DeltaT } from "@open-deltat/client";
import { commitHold, holdSlot, holdTogether } from "../src/lib/bookable-service";
import { openBookingDetailsStore } from "../src/lib/booking-details";
import { openCancelling } from "../src/lib/cancelling";
import { createStillTaken } from "../src/lib/import/still-taken";
import { openGuestMail } from "../src/lib/guest-mail";
import type { Mail } from "../src/lib/mail-server";
import { cancelMyBooking } from "../src/lib/my-bookings";
import { createMyCalendars } from "../src/lib/my-calendars";
import { openMeetingRequestStore } from "../src/lib/meeting-requests";
import { openOpenHolds } from "../src/lib/open-holds";
import { cancelOwnedBooking, deleteOwnedCalendar } from "../src/lib/owned-calendar-service";
import { openBookableRegistry } from "../src/lib/public-bookables";
import { textOnDisk } from "../src/lib/__tests__/database-fixtures";
import { noPayments } from "../src/lib/__tests__/meeting-fixtures";

const PORT_ENV = process.env.DELTAT_INTEGRATION_PORT;
const enabled = PORT_ENV !== undefined && PORT_ENV !== "";
const scratchDir = enabled ? mkdtempSync(join(tmpdir(), "tap-mail-it-")) : "";
const HOUR = 3_600_000;
const OWNER = "https://issuer.test#owner";
const open: { clients: DeltaT[] } = { clients: [] };

function must<T>(outcome: { ok: true; value: T } | { ok: false; error: string }): T {
  if (!outcome.ok) throw new Error(outcome.error);
  return outcome.value;
}

async function restaurant() {
  const dt = new DeltaT({
    host: process.env.DELTAT_INTEGRATION_HOST ?? "127.0.0.1",
    port: Number(PORT_ENV),
    database: `mail${randomUUID().replaceAll("-", "")}`,
    password: process.env.DELTAT_INTEGRATION_PASSWORD ?? "deltat",
  });
  open.clients.push(dt);
  const file = (name: string) => join(scratchDir, `${name}-${randomUUID()}.json`);
  const registry = openBookableRegistry(file("registry"));
  const mailFile = file("mail");
  const sent: Mail[] = [];
  /** Over the file on the disk, so a second one is the site after a restart. */
  const outbox = (now = Date.now) => openGuestMail(mailFile, { dt, site: "https://tap.test", now, server: { from: "bookings@tap.test", send: async (m) => (sent.push(m), "sent") } });
  const details = openBookingDetailsStore(file("details"));
  const stillTaken = createStillTaken({ dt, details, registry });
  const deps = { dt, registry, openHolds: openOpenHolds(file("holds")), requests: openMeetingRequestStore(file("requests")), details, payments: noPayments, stillTaken, cancelling: openCancelling(file("cancelling"), { dt, details, stillTaken }), mail: outbox(), meetings: { bookingCancelled: () => {} } };
  const calendars = createMyCalendars({ ...deps, bookingBase: null, revokePasses: async () => ({ ok: true, value: 0 }) });
  const allDay = [{ start: "00:00", end: "23:00" }];
  const { id } = must(
    await calendars.create(OWNER, {
      name: "Trattoria",
      timezone: "UTC",
      slotMinutes: 60,
      week: { 0: allDay, 1: allDay, 2: allDay, 3: allDay, 4: allDay, 5: allDay, 6: allDay },
      floor: { width: 30, height: 10, marks: [], items: Array.from({ length: 12 }, (_, i) => ({ name: `T${i + 1}`, x: i * 2, y: 0, width: 1, height: 1 })) },
    })
  );
  const tables = registry.get(id)?.floor?.items.map((i) => i.id) ?? [];
  const noon = new Date();
  noon.setUTCDate(noon.getUTCDate() + 2);
  const T = noon.setUTCHours(12, 0, 0, 0);
  const person = () => `https://issuer.test#${randomUUID()}`;
  const book = async (ids: readonly string[], email: string | null, at = T) => {
    const who = person();
    const held = must(ids.length === 1 ? await holdSlot(deps, ids[0] ?? "", at, at + HOUR, who) : await holdTogether(deps, ids, at, at + HOUR, who));
    return { who, ...must(await commitHold(deps, ids[0] ?? "", held.holdId, "Anna", email, who)) };
  };
  return { dt, deps, id, tables, T, sent, outbox, mailFile, book };
}

afterAll(async () => {
  if (!enabled) return;
  await Promise.all(open.clients.map((c) => c.close()));
  rmSync(scratchDir, { recursive: true, force: true });
});

describe.if(enabled)("messages about bookings against a live deltat", () => {
  test("a group gets one confirmation, and one message when the owner cancels one of its tables", async () => {
    const f = await restaurant();
    const booked = await f.book(f.tables.slice(0, 3), "anna@example.com");
    await f.deps.mail.run();
    must(await cancelOwnedBooking(f.deps, { id: f.id, owner: OWNER, bookingId: booked.bookingId }));
    await f.deps.mail.run();
    expect(f.sent.map((m) => m.subject.split(":")[0])).toEqual(["Booked", "Cancelled"]);
    // The address was typed, so the link to the place is all that says where.
    for (const m of f.sent) expect([m.text.includes(`https://tap.test/b/${f.id}`), JSON.stringify(m).includes("Trattoria")]).toEqual([true, false]);
  });

  test("thirty people want one table: only the one who got it is told", async () => {
    const f = await restaurant();
    const tries = await Promise.allSettled(Array.from({ length: 30 }, (_, i) => f.book([f.tables[0] ?? ""], `p${i}@example.com`)));
    const [winner] = tries.flatMap((t, i) => (t.status === "fulfilled" ? [i] : []));
    await f.deps.mail.run();
    expect(f.sent.map((m) => m.to)).toEqual([`p${winner}@example.com`]);
  });

  test("the calendar is deleted: everybody still to come hears it once, and nobody who was there", async () => {
    const f = await restaurant();
    await f.book(f.tables.slice(0, 2), "group@example.com");
    await f.book([f.tables[4] ?? ""], "one@example.com", f.T + HOUR);
    await f.deps.mail.run();
    f.sent.length = 0;
    must(await deleteOwnedCalendar(f.deps, { id: f.id, owner: OWNER }));
    await f.deps.mail.run();
    await f.outbox().run();
    expect(f.sent.map((m) => [m.to, m.calendarFile?.method]).sort()).toEqual([
      ["group@example.com", "CANCEL"],
      ["one@example.com", "CANCEL"],
    ]);
    expect(textOnDisk(f.mailFile)).not.toContain("example.com");
  });

  test("a full evening booked at once, then some cancel: the owner reads each booking once, in one message the next morning", async () => {
    const f = await restaurant();
    f.deps.mail.signedIn(OWNER, "owner@tap.test");
    f.deps.mail.owners.choose(OWNER, "daily");
    const times = Array.from({ length: 5 }, (_, i) => f.T + i * HOUR);
    const booked = await Promise.all(times.flatMap((at) => f.tables.map(async (t) => ({ at, t, ...(await f.book([t], null, at)) }))));
    expect(booked).toHaveLength(60);
    const mine = { ...f.deps, notify: async () => {}, now: Date.now };
    await Promise.all(booked.slice(0, 7).map((b) => cancelMyBooking(mine, b.who, b.bookingId)));
    await f.deps.mail.run();
    expect(f.sent).toEqual([]);
    // The site after a restart, a day later, when the seven that never stood long enough count as gone.
    const nextDay = f.outbox(() => Date.now() + 24 * HOUR);
    await nextDay.run();
    await nextDay.run();
    expect(f.sent.map((m) => [m.to, m.subject])).toEqual([["owner@tap.test", "53 new bookings, 7 cancelled by guests"]]);
    expect(f.sent[0]?.text.split("\n").filter((l) => l.startsWith("- "))).toHaveLength(60);
  });

  test("a guest cancels one table of three twenty times at once: the owner hears of one cancel, about all three", async () => {
    const f = await restaurant();
    f.deps.mail.signedIn(OWNER, "owner@tap.test");
    const { who, bookingId } = await f.book(f.tables.slice(0, 3), null);
    const mine = { ...f.deps, notify: async () => {}, now: Date.now };
    await Promise.allSettled(Array.from({ length: 20 }, () => cancelMyBooking(mine, who, bookingId)));
    await f.deps.mail.run();
    await f.outbox().run();
    expect(f.sent.map((m) => m.subject).filter((s) => s.startsWith("Cancelled"))).toEqual(["Cancelled by the guest: Trattoria, T1, T2, T3"]);
  });
});
