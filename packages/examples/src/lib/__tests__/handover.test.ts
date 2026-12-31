import { describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { dirname } from "node:path";
import { NOT_OPEN_YET, holdSlot, isHiddenFrom } from "../bookable-service";
import { createAccountNames } from "../account-names";
import { DEFAULT_RULES } from "../booking-rules";
import { openDatabase } from "../database";
import { CLAIM_DAYS } from "../handover";
import { createHandovers } from "../handover-service";
import { MANAGE_KEY_LENGTH } from "../manage-key";
import { MAX_CALENDARS_PER_OWNER } from "../my-calendars";
import { openOwnedCalendar, saveAvailability } from "../owned-calendar-service";
import { openBookableRegistry } from "../public-bookables";
import { textOnDisk, withFullDisk } from "./database-fixtures";
import { CARLA, DORA, setupHandover } from "./handover-fixtures";
import { ANNA, BEN, MIN, T, tmpPath } from "./meeting-fixtures";
import { MANY_WRITES_MS } from "./purchase-fixtures";

setDefaultTimeout(MANY_WRITES_MS);
const DAY_MS = 86_400_000;
const WEEK = { 1: [{ start: "09:00", end: "17:00" }] };

describe("the link", () => {
  test("is a secret nobody can guess, and is kept nowhere", async () => {
    const f = setupHandover();
    const path = tmpPath("handover-secret");
    const registry = openBookableRegistry(path);
    registry.register({ id: "tables", name: "Tables", slotMinutes: 60, timezone: "UTC", owner: BEN });
    const { code } = await f.offer("court", BEN);
    const kept = await createHandovers({ ...f.deps, registry }).offer(BEN, "tables");
    if (!kept.ok) throw new Error(kept.error);

    expect(code).toHaveLength(MANAGE_KEY_LENGTH);
    expect(textOnDisk(path)).toContain("offered");
    expect(textOnDisk(path)).not.toContain(kept.value.code);
    expect(JSON.stringify([f.registry.get("court"), f.registry.list(), await f.calendars.list(BEN)])).not.toContain("offered");
  });

  test("closes the calendar until the new owner opens it, and shows it to nobody else", async () => {
    const f = setupHandover();
    f.registry.updateOwned("court", BEN, { listing: { kind: "sports/tennis-court", place: "Lindenhof", lat: 51, lon: 7 } });
    await saveAvailability(f, { id: "court", owner: BEN, week: WEEK, slotMinutes: 60, priceCents: null });
    const { closed, until, code } = await f.offer("court", BEN);

    expect(closed).toBe(true);
    expect(until).toBe(f.clock.now + CLAIM_DAYS * DAY_MS);
    const record = f.registry.get("court");
    if (!record) throw new Error("no calendar");
    expect(record.notOpenYet).toBe("prepared");
    expect(isHiddenFrom(f.registry, record, ANNA)).toBe(true);
    expect(f.registry.listedNear({ lat: 51, lon: 7 }, 50)).toEqual([]);
    expect(f.state.openHours.get("court")).toEqual([]);
    expect(await holdSlot(f, "court", T, T + 60 * MIN, BEN)).toEqual({ ok: false, error: NOT_OPEN_YET });
    // Its hours are kept for the page that the link opens.
    expect(await f.handovers.look(code, null)).toMatchObject({ kind: "offered", calendar: { name: "Court 1", week: WEEK } });
  });

  test("leaves a calendar open where guests have booked, and it goes over with them", async () => {
    const f = setupHandover();
    await f.paid(f.payments, ANNA);
    const { closed, code } = await f.offer("court", BEN);

    expect(closed).toBe(false);
    expect(f.registry.get("court")?.notOpenYet).toBeNull();
    expect(await f.handovers.take(code, CARLA)).toEqual({ ok: true, value: { calendarId: "court" } });
    expect(await f.books()).toMatchObject({ bookings: 1 });
    expect(await f.details.forAccount(ANNA)).toHaveLength(1);
  });

  test("is not made while somebody holds a time, or for a calendar that is still moving over", async () => {
    const f = setupHandover();
    await f.hold(f.payments);
    expect(await f.handovers.offer(BEN, "court")).toMatchObject({ ok: false });
    f.registry.updateOwned("cinema", BEN, { notOpenYet: "old calendar" });
    expect(await f.handovers.offer(BEN, "cinema")).toMatchObject({ ok: false });
    expect(await f.handovers.offer(ANNA, "court")).toMatchObject({ ok: false });
  });

  test("is never made for an example, which is only there for whoever opened it", async () => {
    const f = setupHandover();
    f.registry.register({ id: "made-up", name: "Made up", slotMinutes: 60, timezone: "UTC", owner: BEN, example: true });
    expect(await f.handovers.offer(BEN, "made-up")).toMatchObject({ ok: false, error: expect.stringContaining("example") });
    expect(f.registry.handedOver("made-up")?.handover).toBeNull();
  });

  test("cannot be told apart when it is unknown, used, run out, withdrawn, replaced or refused", async () => {
    const f = setupHandover();
    const used = await f.give("cinema", BEN, CARLA);
    const replaced = (await f.offer("court", BEN)).code;
    const withdrawn = (await f.offer("court", BEN)).code;
    f.handovers.withdraw(BEN, "court");
    const refused = (await f.offer("court", BEN)).code;
    expect(await f.handovers.refuse(refused)).toBe(true);
    const runOut = await f.offer("court", BEN);
    f.clock.now = runOut.until;

    for (const code of ["", "x", used, replaced, withdrawn, refused, runOut.code]) {
      expect(await f.handovers.look(code, DORA)).toEqual({ kind: "gone" });
      expect(await f.handovers.take(code, DORA)).toBeNull();
      expect(await f.handovers.refuse(code)).toBe(false);
    }
    expect(f.registry.ownerOf("court")).toBe(BEN);
    expect(f.registry.ownerOf("cinema")).toBe(CARLA);
  });

  test("changes nothing when its maker opens or takes it", async () => {
    const f = setupHandover();
    const { code } = await f.offer("court", BEN);
    expect(await f.handovers.look(code, BEN)).toEqual({ kind: "own", calendarId: "court" });
    expect(await f.handovers.take(code, BEN)).toMatchObject({ ok: false });
    expect(f.handovers.stateOf(BEN, "court")).toMatchObject({ ok: true, value: { kind: "open" } });
    expect(await f.handovers.take(code, CARLA)).toMatchObject({ ok: true });
  });

  test("tells its maker when it was refused, and deletes nothing", async () => {
    const f = setupHandover();
    await f.paid(f.payments, ANNA);
    const { code } = await f.offer("court", BEN);
    expect(f.registry.get("court")?.notOpenYet).toBeNull();
    await f.handovers.refuse(code);
    expect(f.handovers.stateOf(BEN, "court")).toEqual({ ok: true, value: { kind: "refused", at: f.clock.now } });
    expect(f.registry.ownerOf("court")).toBe(BEN);
    expect(await f.books()).toMatchObject({ bookings: 1, charged: 1 });

    const page = f.registry.get("court");
    expect(page && isHiddenFrom(f.registry, page, ANNA)).toBe(true);
    expect(await holdSlot(f, "court", T + 60 * MIN, T + 120 * MIN, BEN)).toEqual({ ok: false, error: NOT_OPEN_YET });
    expect(await holdSlot(f, "court", T + 60 * MIN, T + 120 * MIN, ANNA)).toMatchObject({ ok: false });
  });

  test("keeps its maker from opening the page meanwhile, or after it was refused", async () => {
    const f = setupHandover();
    await saveAvailability(f, { id: "court", owner: BEN, week: WEEK, slotMinutes: 60, priceCents: null });
    const open = () => openOwnedCalendar(f, { id: "court", owner: BEN });
    const { code } = await f.offer("court", BEN);
    expect(await open()).toMatchObject({ ok: false });
    await f.handovers.refuse(code);
    expect(await open()).toMatchObject({ ok: false });
    expect(f.registry.get("court")?.notOpenYet).toBe("prepared");
    await f.offer("court", BEN);
    f.handovers.withdraw(BEN, "court");
    expect(await open()).toMatchObject({ ok: true });
  });
});

describe("taking it over", () => {
  test("gives everything to the new owner, who then opens it", async () => {
    const f = setupHandover();
    await saveAvailability(f, { id: "court", owner: BEN, week: WEEK, slotMinutes: 60, priceCents: null });
    await f.give("court", BEN, CARLA);

    expect(f.registry.listOwned(CARLA).map((r) => r.id)).toEqual(["court"]);
    expect(f.registry.get("court")?.notOpenYet).toBe("prepared");
    expect(f.state.openHours.get("court")).toEqual([]);
    expect(await openOwnedCalendar(f, { id: "court", owner: CARLA })).toMatchObject({ ok: true, value: { notOpenYet: null } });
    expect(f.state.openHours.get("court")?.length).toBeGreaterThan(0);
    expect(f.handovers.gaveAway(BEN, "court")).toBe(f.clock.now);
    expect(f.handovers.gaveAway(DORA, "court")).toBeNull();
  });

  test("takes the booking rules along, and the old owner is a guest to them now", async () => {
    const f = setupHandover();
    const rules = { ...DEFAULT_RULES, noticeMinutes: 7 * 24 * 60, cancel: { kind: "never" }, bookingsPerPerson: 2 } as const;
    await f.paid(f.payments, ANNA);
    f.registry.updateOwned("court", BEN, { rules, priceCents: null, bookingMode: "soon" });
    const soon = { from: T + 60 * MIN, to: T + 120 * MIN };
    const { code } = await f.offer("court", BEN);
    expect(await f.handovers.look(code, null)).toMatchObject({ calendar: { rules } });
    await f.handovers.take(code, CARLA);
    expect(f.registry.get("court")).toMatchObject({ rules, bookingMode: "soon", notOpenYet: null });
    expect(await holdSlot(f, "court", soon.from, soon.to, BEN)).toMatchObject({ ok: false });
    expect(await holdSlot(f, "court", soon.from, soon.to, CARLA)).toMatchObject({ ok: true });
  });

  test("leaves the page of the old owner's short name, and stands on the new owner's only if they want", async () => {
    const f = setupHandover();
    await f.paid(f.payments, ANNA);
    f.registry.updateOwned("court", BEN, { underName: true });
    const names = createAccountNames({ given: () => null, hasName: () => true, registry: f.registry });
    expect(names.places(BEN).map((p) => p.id)).toEqual(["court"]);
    await f.give("court", BEN, CARLA);
    expect([names.places(BEN), names.places(CARLA), names.calendar(BEN, "court"), names.calendar(CARLA, "court")]).toEqual([[], [], null, null]);
    expect(names.show(CARLA, "court", true)).toMatchObject({ ok: true });
    expect(names.places(CARLA).map((p) => p.id)).toEqual(["court"]);
  });

  test("an example of the new owner takes no room from it", async () => {
    const f = setupHandover();
    for (let i = 1; i < MAX_CALENDARS_PER_OWNER; i += 1) f.registry.register({ id: `c${i}`, name: `C ${i}`, slotMinutes: 60, timezone: "UTC", owner: CARLA });
    f.registry.register({ id: "made-up", name: "Made up", slotMinutes: 60, timezone: "UTC", owner: CARLA, example: true });
    await f.give("court", BEN, CARLA);
    expect(f.registry.ownerOf("court")).toBe(CARLA);
  });

  test("answers the same press again, and only to who took it", async () => {
    const f = setupHandover();
    const code = await f.give("court", BEN, CARLA);
    f.clock.now += 30 * DAY_MS;
    expect(await f.handovers.take(code, CARLA)).toEqual({ ok: true, value: { calendarId: "court" } });
    expect(await f.handovers.look(code, CARLA)).toEqual({ kind: "taken", calendarId: "court" });
    expect(await f.handovers.take(code, BEN)).toBeNull();
  });

  test("goes to exactly one of many who press at once", async () => {
    const f = setupHandover();
    const { code } = await f.offer("court", BEN);
    const people = Array.from({ length: 20 }, (_, i) => `https://issuer.test#person${i}`);
    const answers = await Promise.all(people.map((p) => f.handovers.take(code, p)));
    expect(answers.filter((a) => a?.ok)).toHaveLength(1);
    expect(answers.filter((a) => a === null)).toHaveLength(19);
    expect(f.registry.ownerOf("court")).toBe(people[answers.findIndex((a) => a?.ok)]);
  });

  test("is one step on the disk: a full one leaves the old owner, and the same press works later", async () => {
    const f = setupHandover();
    const path = tmpPath("handover-one-step");
    const registry = openBookableRegistry(path);
    registry.register({ id: "tables", name: "Tables", slotMinutes: 60, timezone: "UTC", owner: BEN });
    const handovers = createHandovers({ ...f.deps, registry });
    const offered = await handovers.offer(BEN, "tables");
    if (!offered.ok) throw new Error(offered.error);
    const { code } = offered.value;

    await withFullDisk(path, async () => {
      await expect(handovers.take(code, CARLA)).rejects.toThrow("full");
    });
    // The write went through, and the step as a whole did not.
    const database = openDatabase(dirname(path));
    const { inOneGo } = database;
    const cut = spyOn(database, "inOneGo").mockImplementationOnce((work) =>
      inOneGo(() => {
        work();
        throw new Error("the power went out");
      })
    );
    await expect(handovers.take(code, CARLA)).rejects.toThrow("power");
    cut.mockRestore();
    expect(registry.ownerOf("tables")).toBe(BEN);
    expect(openBookableRegistry(path).ownerOf("tables")).toBe(BEN);
    expect(await handovers.take(code, CARLA)).toMatchObject({ ok: true });
    expect(openBookableRegistry(path).ownerOf("tables")).toBe(CARLA);
  });

  test("keeps to how many calendars and tables one account can have", async () => {
    const f = setupHandover();
    const { code } = await f.offer("court", BEN);
    for (let i = 0; i < 20; i += 1) f.registry.register({ id: `own${i}`, name: "Mine", slotMinutes: 30, timezone: "UTC", owner: CARLA });
    expect(await f.handovers.take(code, CARLA)).toMatchObject({ ok: false, error: expect.stringContaining("20 calendars") });
    f.registry.unregisterOwned("own0", CARLA);
    // The place that is left is spoken for by one that is being made at this moment.
    const creating = f.calendars.create(CARLA, { name: "Another", timezone: "UTC" });
    expect(await f.handovers.take(code, CARLA)).toMatchObject({ ok: false });
    expect(await creating).toMatchObject({ ok: true });
    expect(await f.handovers.take(code, DORA)).toMatchObject({ ok: true });
  });

  test("waits while bookings are being copied into it", async () => {
    const f = setupHandover({ isImporting: (account) => account === BEN });
    const { code } = await f.offer("court", BEN);
    expect(await f.handovers.take(code, CARLA)).toMatchObject({ ok: false });
    expect(f.registry.ownerOf("court")).toBe(BEN);
  });
});
