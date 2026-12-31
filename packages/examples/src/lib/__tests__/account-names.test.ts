import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAccountNames } from "../account-names";
import { MAX_GIVEN_UP, NOTHING_OFFLINE, openNameRegistry, takenOffline, takenOnline, type Offline } from "../name-registry";
import { openBookableRegistry } from "../public-bookables";

const ANN = "https://id.example#ann";
const BEN = "https://id.example#ben";
const LISTING = { kind: "sport/tennis-court", place: "Ehrenfeld, Cologne", lat: 50.95, lon: 6.92 } as const;

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "account-names-"));
  const state: { offline: Offline; now: number } = { offline: NOTHING_OFFLINE, now: Date.UTC(2027, 0, 1) };
  const open = () => openNameRegistry({ path: join(dir, "names.json"), offline: () => state.offline, now: () => state.now });
  const at = { names: open() };
  const registry = openBookableRegistry(join(dir, "bookables.json"));
  const make = (id: string, name: string, owner: string) => registry.register({ id, name, slotMinutes: 60, timezone: "Europe/Berlin", owner });
  make("ann-court", "Court 1", ANN);
  make("ann-private", "Therapy", ANN);
  make("ben-room", "Room", BEN);
  registry.updateOwned("ann-court", ANN, { listing: LISTING });
  const accounts = createAccountNames({ given: () => ({ names: at.names, addressOf: (name) => `https://delt.at/at/${name}` }), registry });
  return { accounts, registry, state, names: () => at.names, restart: () => (at.names = open()) };
}

describe("the name of an account", () => {
  test("is taken by an account that has a calendar, and shows its address", () => {
    const { accounts, registry } = setup();
    expect(accounts.mine(ANN)).toBeNull();
    expect(accounts.take(ANN, "studio")).toEqual({ ok: true, value: { name: "studio", address: "https://delt.at/at/studio", offline: null, mayChange: true } });
    expect(accounts.mine(ANN)?.name).toBe("studio");
    expect(accounts.accountOf("studio")).toBe(ANN);
    registry.unregisterOwned("ben-room", BEN);
    expect(accounts.take(BEN, "other").ok).toBe(false);
  });

  test("is refused when it is reserved, no name at all, or somebody else's, an account's or a server's", () => {
    const { accounts, names } = setup();
    names().claim({ kind: "server", key: "k" }, "club", () => true);
    accounts.take(ANN, "studio");
    for (const wanted of ["www", "Studio", "xn--studio", "studio", "club", ""]) expect(accounts.take(BEN, wanted).ok).toBe(false);
    expect(accounts.mine(BEN)).toBeNull();
    // Nor does a server get the account's.
    expect(names().claim({ kind: "server", key: "k" }, "studio", () => true)).toEqual({ ok: false, why: "taken" });
    expect(accounts.accountOf("club")).toBeNull();
  });

  test("changes at once, only when the new one was free, and the old one stays closed to others", () => {
    const { accounts } = setup();
    accounts.take(ANN, "studio");
    accounts.take(BEN, "room");
    expect(accounts.take(ANN, "room").ok).toBe(false);
    expect(accounts.accountOf("studio")).toBe(ANN);
    expect(accounts.take(ANN, "atelier").ok).toBe(true);
    expect(accounts.accountOf("studio")).toBeNull();
    expect(accounts.accountOf("atelier")).toBe(ANN);
    expect(accounts.take(BEN, "studio").ok).toBe(false);
    expect(accounts.take(ANN, "studio").ok).toBe(true);
  });

  test("cannot be changed again and again", () => {
    const { accounts } = setup();
    const taken = Array.from({ length: MAX_GIVEN_UP + 2 }, (_, i) => accounts.take(ANN, `studio-${i}`).ok);
    expect(taken.filter((ok) => !ok)).toHaveLength(1);
    expect(taken.at(-1)).toBe(false);
  });

  test("stays offline over a restart, without the note, and comes back when it is undone", () => {
    const { accounts, state, names, restart } = setup();
    accounts.take(ANN, "studio");
    const rows = [{ name: "studio", holder: { kind: "account", account: ANN } as const, since: 0, seenAt: 0, givenUpAt: null }];
    const offline = takenOffline({ offline: state.offline, names: rows, name: "studio", owner: true, note: "secret note", at: 1 });
    if (typeof offline === "string") throw new Error(offline);
    state.offline = offline;
    restart();
    expect(accounts.accountOf("studio")).toBeNull();
    expect(accounts.mine(ANN)).toMatchObject({ offline: expect.any(String), mayChange: false });
    expect(JSON.stringify(accounts.mine(ANN))).not.toContain("secret");
    // The owner was taken offline too, so there is no other name either.
    expect(accounts.take(ANN, "atelier").ok).toBe(false);
    expect(accounts.take(BEN, "studio").ok).toBe(false);
    state.offline = takenOnline(state.offline, "studio") ?? NOTHING_OFFLINE;
    expect(names().holderOf("studio")).toEqual({ kind: "account", account: ANN });
    expect(accounts.mine(ANN)?.offline).toBeNull();
  });

  test("is nobody's where names are not given out", () => {
    const { registry } = setup();
    const accounts = createAccountNames({ given: () => null, registry });
    expect(accounts.on()).toBe(false);
    expect(accounts.mine(ANN)).toBeNull();
    expect(accounts.take(ANN, "studio").ok).toBe(false);
    expect(accounts.accountOf("studio")).toBeNull();
  });
});

describe("the calendars under the name", () => {
  test("are those in search and those the owner put there, and nobody else's", () => {
    const { accounts, registry } = setup();
    expect(accounts.places(ANN).map((p) => p.name)).toEqual(["Court 1"]);
    expect(accounts.calendar(ANN, "ann-court")?.id).toBe("ann-court");
    // Only people with its link know this one.
    expect(accounts.calendar(ANN, "ann-private")).toBeNull();
    expect(accounts.calendar(ANN, "ben-room")).toBeNull();
    expect(accounts.calendar(ANN, "no-such")).toBeNull();

    expect(accounts.show(BEN, "ann-private", true).ok).toBe(false);
    expect(accounts.places(ANN)).toHaveLength(1);
    expect(accounts.show(ANN, "ann-private", true).ok).toBe(true);
    expect(accounts.places(ANN).map((p) => p.id).sort()).toEqual(["ann-court", "ann-private"]);
    expect(accounts.places(ANN).find((p) => p.id === "ann-private")).toMatchObject({ place: null, kind: null });
    // Not in search because of it.
    expect(registry.get("ann-private")?.listing).toBeNull();

    accounts.show(ANN, "ann-private", false);
    expect(accounts.calendar(ANN, "ann-private")).toBeNull();
    registry.updateOwned("ann-court", ANN, { listing: null });
    expect(accounts.places(ANN)).toEqual([]);
  });

  test("a table is under the name when its place is", () => {
    const { accounts, registry } = setup();
    const item = { id: "table-1", name: "T1", kind: "table", shape: "round", x: 0, y: 0, w: 1, h: 1, seats: 2 };
    registry.updateOwned("ann-private", ANN, { floor: { revision: 1, items: [item], decor: [] } as never });
    expect(accounts.calendar(ANN, "table-1")).toBeNull();
    accounts.show(ANN, "ann-private", true);
    expect(accounts.calendar(ANN, "table-1")?.id).toBe("table-1");
  });

  test("one that is still moving over from an old calendar is not there until it is open", () => {
    const { accounts, registry } = setup();
    registry.updateOwned("ann-court", ANN, { notOpenYet: "old calendar" });
    expect(accounts.places(ANN)).toEqual([]);
    expect(accounts.calendar(ANN, "ann-court")).toBeNull();
    registry.updateOwned("ann-court", ANN, { notOpenYet: null });
    expect(accounts.places(ANN)).toHaveLength(1);
  });

  test("nothing but yes or no is kept, and what is so already is not written again", () => {
    const { accounts, registry } = setup();
    for (const shown of ["x".repeat(900_000), 1, null, { yes: true }]) expect(accounts.show(ANN, "ann-private", shown).ok).toBe(false);
    expect(registry.get("ann-private")?.underName).toBe(false);
    const written: string[] = [];
    const counted = createAccountNames({ given: () => null, hasName: () => true, registry: { ...registry, updateOwned: (id, ...more) => (written.push(id), registry.updateOwned(id, ...more)) } });
    for (const shown of [false, true, true]) expect(counted.show(ANN, "ann-private", shown).ok).toBe(true);
    expect(written).toEqual(["ann-private"]);
    expect(counted.show(BEN, "ann-private", true).ok).toBe(false);
    expect(counted.show(ANN, "no-such", true).ok).toBe(false);
  });

  test("cannot be chosen where there are no names, but on a site that has one itself", () => {
    const { registry } = setup();
    expect(createAccountNames({ given: () => null, registry }).show(ANN, "ann-private", true).ok).toBe(false);
    expect(registry.get("ann-private")?.underName).toBe(false);
    expect(createAccountNames({ given: () => null, hasName: () => true, registry }).show(ANN, "ann-private", true).ok).toBe(true);
  });

  test("a calendar from before there were names is not under one", () => {
    const { registry } = setup();
    expect(registry.get("ann-private")?.underName).toBe(false);
  });
});
