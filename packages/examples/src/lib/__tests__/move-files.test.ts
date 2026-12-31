import { expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readAccounts } from "../accounts";
import { openBookingDetailsStore } from "../booking-details";
import { openBookingPassStore } from "../booking-passes";
import { dataSettings, movedStores } from "../data-files";
import { openImports } from "../import/imports";
import { openMeetingRequestStore } from "../meeting-requests";
import { OVERLAP_MS, bringOverLate, moveBack, moveFiles, type Store } from "../move-files";
import { openOpenHolds } from "../open-holds";
import { openBookableRegistry } from "../public-bookables";
import { openPurchaseStore } from "../purchases";
import { rowsOnDisk } from "./database-fixtures";

const [ANNA, OWNER] = ["https://issuer.test#anna", "https://issuer.test#owner"];
const T = 2_083_226_400_000;

/** One file of each store, as the last version without a database wrote it. */
const OLD = {
  ACCOUNTS_PATH: { version: 1, accounts: [{ id: "a1", email: "ada@example.org", name: "Ada", owner: true, passwordHash: "$argon2id$not-a-hash", createdAt: 1, passwordAt: 5 }] },
  // Never was a file, and becomes one when somebody goes back.
  BLOCKS_PATH: { version: 1, blocks: [{ key: `account ${ANNA}`, kind: "account", id: ANNA, count: 2, until: T, note: null }] },
  BOOKING_DETAILS_PATH: {
    version: 1,
    rows: [
      { bookingId: "b1", calendarId: "cal1", account: ANNA, name: "Anna Example", email: "anna@example.com", note: "Ring twice", source: "web", createdAt: T },
      // From before a booking had an account.
      { bookingId: "b2", calendarId: "cal1", name: "Ben", email: null, note: null, source: "web", createdAt: T },
      { bookingId: "old", calendarId: "cal1", account: null, name: "Vera", email: null, note: null, source: "import", createdAt: 0, oldEntry: { label: "ref_old", start: T, end: T + 3_600_000, wholeDay: false, places: 1, lacks: [] } },
    ],
  },
  BOOKING_PASSES_PATH: {
    version: 1,
    passes: [
      {
        id: "p1", tokenHash: "b25b94b51cdb212c4643aa3e025e503d24b76402f4c4a5858f8af9d5797c598c", calendarId: "cal1", createdBy: OWNER, label: null, from: T, to: T + 14_400_000, lengthsMinutes: [30], uses: 1,
        expiresAt: T, createdAt: 1, state: { status: "active", usesLeft: 1 }, claim: { principal: "https://issuer.test#guest", name: null },
        holds: [{ holdId: "hold1", start: T, end: T + 1_800_000, expiresAt: 2, placedBy: "https://issuer.test#guest", outcome: { status: "live" } }],
        audit: [{ at: 1, action: "hold", principal: "https://issuer.test#guest", detail: "hold1" }],
      },
    ],
  },
  CANCELLING_PATH: [{ bookings: [{ id: "b7", resourceId: "cal1" }, { id: "b8", resourceId: "cal2" }], oldEntries: [], until: T }],
  GUEST_MAIL_PATH: {
    rows: [
      {
        id: "booked:ref_1", kind: "booked", label: "ref_1", calendarIds: ["cal1"], start: T, end: T + 1, timezone: "Europe/Berlin", title: "Simon's week", pageId: "cal1", createdAt: 1, refusals: 0, copies: 0,
        reader: { who: "guest", email: "anna@example.com", confirmed: false, hasAccount: true, refunded: false }, notBefore: 1, giveUpAt: T,
      },
    ],
    sent: [{ id: "booked:ref_0", at: 1 }],
    accounts: { [OWNER]: { email: "simon@owner.test", when: "daily" } },
    used: { [`by booked ${ANNA}`]: { since: 1, count: 1 } },
  },
  IMPORTS_PATH: {
    rows: [
      {
        id: "i1", owner: OWNER, createdAt: 1, name: "Studio", calendarIds: ["cal1"], doing: null, saidYesTo: null, zone: "Europe/Berlin", by: null, parts: [{ label: null, resourceIds: ["cal1"] }], wholeDays: "close", link: null,
        fingerprint: "f", until: "2037-01-01", repeats: false, untilChosen: false, readAt: 1, oldRows: null, unsure: [], free: [], guessed: [], textDeleted: false,
      },
    ],
  },
  MEETING_REQUESTS_PATH: {
    version: 1,
    requests: [
      {
        id: "r1", calendarId: "cal1", requester: ANNA, contact: { name: "Anna Example", email: "anna@example.com", emailVerified: true }, start: T, end: T + 1_800_000, note: null, createdAt: 1,
        decision: { status: "approved", decidedAt: 2, bookingId: "b1" },
      },
    ],
  },
  OPEN_HOLDS_PATH: { rows: [{ holdId: "h1", calendarId: "seat1", start: T, end: T + 1, expiresAt: T, account: ANNA, more: [{ calendarId: "seat2", holdId: "h2", bookingId: "b9" }] }] },
  PUBLIC_BOOKABLES_PATH: {
    version: 1,
    records: [
      { id: "cal1", name: "Simon's week", slotMinutes: 30, timezone: "Europe/Berlin", createdAt: 1, keyHash: "f120", priceCents: null, currency: "EUR", week: { 1: [{ start: "09:00", end: "17:00" }] }, owner: OWNER },
      // From before a calendar had an owner, a price or hours.
      { id: "cal2", name: "Chair", slotMinutes: 60, timezone: "UTC", createdAt: 0, keyHash: "e4" },
    ],
  },
  PURCHASES_PATH: {
    rows: [
      {
        id: "h1", calendarId: "seat1", start: T, end: T + 1, more: [], holdExpiresAt: 3, account: ANNA, seller: "acct_owner", amountCents: 5000, currency: "EUR", label: "ref_2", booker: null,
        page: { title: "Seat 1", when: "Sun 6 Jan", returnUrl: "https://tap.test/pay" }, createdAt: 1, state: { kind: "paid", paymentId: "pi_1", bookingId: "b1" },
      },
    ],
  },
  SIGN_INS_PATH: { version: 1, rows: [["Client:x", { payload: { client_id: "x", client_id_issued_at: 1 }, until: null }], ["Grant:y", { payload: { clientId: "x", accountId: "a1" }, until: T }]] },
};
type Setting = keyof typeof OLD;

function site(files: Partial<Record<Setting, unknown>> = OLD) {
  const folder = mkdtempSync(join(tmpdir(), "tap-move-"));
  const env = Object.fromEntries(dataSettings.map((setting) => [setting, join(folder, `${setting}.json`)]));
  const at = (setting: string): string => join(folder, `${setting}.json`);
  for (const [setting, file] of Object.entries(files)) writeFileSync(at(setting), typeof file === "string" ? file : JSON.stringify(file));
  const stores = movedStores(env);
  const store = (setting: Setting): Store => {
    const found = stores.find(({ path }) => path === at(setting));
    if (!found) throw new Error(setting);
    return found;
  };
  /** Another process that starts as the site does, and then runs `then`. */
  const start = (then = "") => {
    const lib = JSON.stringify(join(import.meta.dir, ".."));
    const run = Bun.spawnSync([process.execPath, "-e", `const lib = ${lib}; await import(lib + "/data-files-live.ts"); ${then}; process.exit(0)`], { env: { PATH: process.env.PATH, ...env }, stderr: "pipe" });
    return { ok: run.exitCode === 0, said: run.stderr.toString(), out: run.stdout.toString() };
  };
  /** Everything in the folder, to compare. */
  const contents = () => readdirSync(folder, { recursive: true }).map(String).sort().filter((f) => statSync(join(folder, f)).isFile()).map((f) => [f, readFileSync(join(folder, f), "utf-8")]);
  return { folder, at, stores, store, start, contents, json: (setting: Setting): unknown => JSON.parse(readFileSync(at(setting), "utf-8")) };
}
const quiet = () => spyOn(console, "error").mockImplementation(() => {});

test("what every store had in its file is there, and going back writes the same files again", async () => {
  const s = site();
  moveFiles(s.stores);
  expect(s.stores).toHaveLength(Object.keys(OLD).length);
  const names = (rows: readonly { name: string }[]) => rows.map((r) => r.name);
  expect(names(readAccounts(s.at("ACCOUNTS_PATH")))).toEqual(["Ada"]);
  const details = openBookingDetailsStore(s.at("BOOKING_DETAILS_PATH"), { now: () => T });
  expect((await details.forCalendar("cal1")).map((d) => [d.name, d.account])).toEqual([["Anna Example", ANNA], ["Ben", null], ["Vera", null]]);
  expect(openBookingPassStore(s.at("BOOKING_PASSES_PATH")).get("p1")?.holds).toHaveLength(1);
  expect(names(openImports(s.at("IMPORTS_PATH")).list())).toEqual(["Studio"]);
  expect(openMeetingRequestStore(s.at("MEETING_REQUESTS_PATH")).get("r1")?.decision.status).toBe("approved");
  expect(openOpenHolds(s.at("OPEN_HOLDS_PATH"), { now: () => 0 }).get("h1")?.more).toHaveLength(1);
  const registry = openBookableRegistry(s.at("PUBLIC_BOOKABLES_PATH"));
  expect(names(registry.listOwned(OWNER))).toEqual(["Simon's week"]);
  expect(registry.get("cal2")).toMatchObject({ week: {}, bookingMode: "instant", priceCents: null });
  expect(openPurchaseStore(s.at("PURCHASES_PATH")).get("h1")?.state.kind).toBe("paid");

  // The files are kept as they were, and an older version does not start on what is in their place.
  for (const setting of Object.keys(OLD)) {
    expect(readFileSync(join(s.folder, "before-sqlite", `${setting}.json`), "utf-8")).toBe(JSON.stringify(OLD[setting as Setting]));
    expect(() => JSON.parse(readFileSync(s.at(setting), "utf-8"))).toThrow();
  }
  const [aside] = moveBack(s.stores);
  for (const [setting, file] of Object.entries(OLD)) {
    // Some files had no version in them. Nothing minds one.
    expect(s.json(setting as Setting)).toEqual(Array.isArray(file) || setting === "GUEST_MAIL_PATH" ? file : { version: 1, ...file });
  }
  expect(readdirSync(s.folder).filter((f) => !f.endsWith(".json"))).toEqual([(aside ?? "").slice(s.folder.length + 1)]);

  // And to the new version once more, with what the older one did meanwhile.
  writeFileSync(s.at("OPEN_HOLDS_PATH"), JSON.stringify({ rows: [] }));
  expect(s.start()).toMatchObject({ ok: true, said: "" });
  expect(s.start(`process.stdout.write(String((await import(lib + "/open-holds.ts")).openOpenHolds(process.env.OPEN_HOLDS_PATH, { now: () => 0 }).get("h1")))`).out).toBe("undefined");
});

test("a start with a file that cannot be read stops, names it and touches nothing", () => {
  const [good] = OLD.PURCHASES_PATH.rows;
  const damaged: Partial<Record<Setting, unknown>>[] = [
    { PUBLIC_BOOKABLES_PATH: '{"version":1,"records":[{"id":"ca' },
    { MEETING_REQUESTS_PATH: "[]" },
    { BOOKING_DETAILS_PATH: "" },
    // JSON, but one that the site must not go on without.
    { ACCOUNTS_PATH: { version: 1, accounts: [{ id: "a1" }] } },
    { PURCHASES_PATH: { rows: [good, { ...good, id: "h2", state: { kind: "from_a_newer_version" } }] } },
  ];
  for (const file of damaged) {
    const s = site({ ...OLD, ...file });
    const before = s.contents();
    const { ok, said } = s.start();
    expect([ok, said.includes("cannot be read"), said.includes(s.at(Object.keys(file).join()))]).toEqual([false, true, true]);
    expect(s.contents()).toEqual(before);
  }
});

test("messages that cannot be read are put aside, and the site starts", () => {
  const s = site({ ...OLD, GUEST_MAIL_PATH: "{ half a" });
  const { ok, said } = s.start();
  expect([ok, said.includes("GUEST_MAIL_PATH.json.unreadable")]).toEqual([true, true]);
  expect(readFileSync(`${s.at("GUEST_MAIL_PATH")}.unreadable`, "utf-8")).toBe("{ half a");
});

test("started again, nothing moves again; without its database the site does not start with nothing", () => {
  const s = site();
  expect(s.start().ok).toBe(true);
  const kept = s.contents().filter(([name]) => !name?.startsWith("tap.sqlite"));
  expect(s.start().ok).toBe(true);
  expect(s.contents().filter(([name]) => !name?.startsWith("tap.sqlite"))).toEqual(kept);
  for (const part of ["", "-wal", "-shm"]) rmSync(join(s.folder, `tap.sqlite${part}`), { force: true });
  const { ok, said } = s.start();
  expect([ok, said.includes("Restore it from a backup")]).toEqual([false, true]);
  expect(s.start().ok).toBe(false);

  writeFileSync(join(s.folder, "tap.sqlite"), "not a database".repeat(1_000));
  expect(s.start()).toMatchObject({ ok: false, said: expect.stringContaining("tap.sqlite cannot be read") });
});

test("a new site makes no database before there is something to keep", () => {
  const s = site({});
  expect(s.start().ok).toBe(true);
  expect(readdirSync(s.folder)).toEqual([]);
});

test("cut off at any step, the next start ends up in the same place", () => {
  const steps: ((s: ReturnType<typeof site>) => void)[] = [
    // Taken away, and the note not there yet.
    (s) => {
      mkdirSync(join(s.folder, "before-sqlite"));
      renameSync(s.at("BOOKING_DETAILS_PATH"), join(s.folder, "before-sqlite", "BOOKING_DETAILS_PATH.json.moving"));
    },
    // In the database, and the old file not at its last place yet.
    (s) => {
      expect(s.start().ok).toBe(true);
      const kept = join(s.folder, "before-sqlite", "BOOKING_DETAILS_PATH.json");
      renameSync(kept, `${kept}.moving`);
    },
    // The same without the note.
    (s) => {
      expect(s.start().ok).toBe(true);
      const kept = join(s.folder, "before-sqlite", "BOOKING_DETAILS_PATH.json");
      renameSync(kept, `${kept}.moving`);
      rmSync(s.at("BOOKING_DETAILS_PATH"));
    },
  ];
  for (const cutOff of steps) {
    const s = site();
    cutOff(s);
    moveFiles(s.stores);
    expect(rowsOnDisk(s.at("BOOKING_DETAILS_PATH"))).toEqual(OLD.BOOKING_DETAILS_PATH.rows);
    expect(readdirSync(join(s.folder, "before-sqlite")).sort()).toEqual(Object.keys(OLD).map((setting) => `${setting}.json`).sort());
    expect(s.start()).toMatchObject({ ok: true, said: "" });
  }
});

test("what an older version still writes comes over, without taking back what happened here", async () => {
  const s = site();
  moveFiles(s.stores);
  const [path, store] = [s.at("BOOKING_DETAILS_PATH"), s.store("BOOKING_DETAILS_PATH")];
  const [anna, ben, vera] = OLD.BOOKING_DETAILS_PATH.rows;
  const here = openBookingDetailsStore(path, { now: () => T });
  const mine = { bookingId: "mine", calendarId: "cal1", account: ANNA, name: "Here", email: null, note: null, source: "web", createdAt: T } as const;
  await here.put(mine);
  await here.erase({ bookingId: "old" });

  // The older version knows nothing of these two. It books one more, changes one and deletes one.
  const theirs = { ...mine, bookingId: "theirs", name: "There" };
  writeFileSync(path, JSON.stringify({ version: 1, rows: [{ ...anna, note: null }, vera, theirs] }));
  bringOverLate(store);
  const ids = async () => (await here.forCalendar("cal1")).map((d) => d.bookingId).sort();
  expect(await ids()).toEqual(["b1", "mine", "theirs"]);
  expect((await here.get("b1"))?.note).toBeNull();
  expect(await here.get(ben?.bookingId ?? "")).toBeUndefined();

  // Once more: only what is new since its last file counts.
  await here.erase({ bookingId: "theirs" });
  writeFileSync(path, JSON.stringify({ version: 1, rows: [{ ...anna, note: null }, vera, theirs, { ...theirs, bookingId: "last" }] }));
  bringOverLate(store);
  expect(await ids()).toEqual(["b1", "last", "mine"]);
  bringOverLate(store);
  expect(await ids()).toEqual(["b1", "last", "mine"]);
  expect(() => JSON.parse(readFileSync(path, "utf-8"))).toThrow();
});

test("a half written file of an older version is left for the next look", async () => {
  const s = site();
  moveFiles(s.stores);
  writeFileSync(s.at("BOOKING_DETAILS_PATH"), '{"version":1,"rows":[');
  expect(() => bringOverLate(s.store("BOOKING_DETAILS_PATH"))).toThrow();
  expect(rowsOnDisk(s.at("BOOKING_DETAILS_PATH"))).toHaveLength(3);
  writeFileSync(s.at("BOOKING_DETAILS_PATH"), JSON.stringify({ version: 1, rows: [] }));
  bringOverLate(s.store("BOOKING_DETAILS_PATH"));
  expect(rowsOnDisk(s.at("BOOKING_DETAILS_PATH"))).toEqual([]);
});

test("an older version that worked alone after the move is not mixed in: the site does not start", () => {
  const s = site();
  expect(s.start().ok).toBe(true);
  writeFileSync(s.at("PUBLIC_BOOKABLES_PATH"), JSON.stringify({ version: 1, records: [] }));
  const later = new Date(Date.now() + OVERLAP_MS + 60_000);
  utimesSync(s.at("PUBLIC_BOOKABLES_PATH"), later, later);
  const { ok, said } = s.start();
  expect([ok, said.includes("an older version of the site has written"), said.includes(s.at("PUBLIC_BOOKABLES_PATH"))]).toEqual([false, true, true]);
  expect(s.json("PUBLIC_BOOKABLES_PATH")).toEqual({ version: 1, records: [] });
});

test("going back while the site runs: it cannot confirm anything that the older version would not know", () => {
  const s = site();
  const said = quiet();
  moveFiles(s.stores);
  const registry = openBookableRegistry(s.at("PUBLIC_BOOKABLES_PATH"));
  registry.updateOwned("cal1", OWNER, { name: "Last change" });
  const back = Bun.spawnSync([process.execPath, "run", join(import.meta.dir, "../../../../../demo/scripts/back-to-files.ts")], {
    env: { PATH: process.env.PATH, ...Object.fromEntries(s.stores.map(({ path }) => [path.slice(s.folder.length + 1, -".json".length), path])) },
  });
  expect(back.exitCode).toBe(0);
  expect(back.stdout.toString()).toContain("Everything is in the JSON files again");
  expect(s.json("PUBLIC_BOOKABLES_PATH")).toMatchObject({ records: [{ name: "Last change" }, { name: "Chair" }] });
  expect(() => registry.updateOwned("cal1", OWNER, { name: "Too late" })).toThrow();
  // Nor does it take the files away again.
  s.stores.forEach((store) => expect(() => bringOverLate(store)).toThrow());
  expect(s.json("PUBLIC_BOOKABLES_PATH")).toMatchObject({ records: [{ name: "Last change" }, { name: "Chair" }] });
  expect(existsSync(join(s.folder, "tap.sqlite"))).toBe(false);
  said.mockRestore();
});
