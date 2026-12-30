import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GIVEN_UP_CLOSED_MS, MAX_GIVEN_UP, NOTHING_OFFLINE, UNHEARD_MS, openNameRegistry, takenOffline, takenOnline, type Holder, type Offline } from "../name-registry";

const dir = mkdtempSync(join(tmpdir(), "names-"));
afterAll(() => rmSync(dir, { recursive: true }));

const DAY = 86_400_000;
const server = (key: string): Holder => ({ kind: "server", key });
const [ANNA, BEN] = [server("anna"), server("ben")];
const CARL: Holder = { kind: "account", account: "iss#carl" };
const yes = () => true;

const world = { now: 1_000 * DAY, offline: NOTHING_OFFLINE as Offline, file: 0 };
const open = (canonicalAccount?: (account: string) => string) =>
  openNameRegistry({ path: join(dir, `${world.file}.json`), offline: () => world.offline, now: () => world.now, canonicalAccount });
beforeEach(() => Object.assign(world, { now: 1_000 * DAY, offline: NOTHING_OFFLINE, file: world.file + 1 }));

describe("first come, first served", () => {
  test("whoever asks first has it, and nobody else gets it", () => {
    const names = open();
    expect(names.claim(ANNA, "club", yes)).toEqual({ ok: true, name: "club" });
    expect(names.claim(BEN, "club", yes)).toEqual({ ok: false, why: "taken" });
    expect(names.claim(CARL, "club", yes)).toEqual({ ok: false, why: "taken" });
    expect(names.holderOf("club")).toEqual(ANNA);
    expect(names.nameOf(BEN)).toBeUndefined();
  });

  test("asking again for the own name is no new name", () => {
    const names = open();
    names.claim(ANNA, "club", yes);
    expect(names.claim(ANNA, "club", () => false)).toEqual({ ok: true, name: "club" });
  });

  test("a word that cannot be a name is refused, and so is a new one when too many were given out", () => {
    const names = open();
    expect(names.claim(ANNA, "www", yes)).toEqual({ ok: false, why: "bad" });
    expect(names.claim(ANNA, "club", () => false)).toEqual({ ok: false, why: "too_many" });
    expect(names.holderOf("club")).toBeUndefined();
  });

  test("the budget for new names is only asked when everything else is right", () => {
    const names = open();
    names.claim(ANNA, "club", yes);
    const asked: string[] = [];
    names.claim(BEN, "club", () => asked.push("taken") > 0);
    names.claim(BEN, "www", () => asked.push("bad") > 0);
    expect(asked).toEqual([]);
  });

  test("a restart changes nothing, the secret for the ids of guests included", () => {
    const before = open();
    before.claim(ANNA, "club", yes);
    const after = open();
    expect(after.holderOf("club")).toEqual(ANNA);
    expect(after.guestSecret).toBe(before.guestSecret);
    expect(before.guestSecret.length).toBeGreaterThan(40);
  });

  test("the secret is kept before the first name is given out", () => {
    const { guestSecret } = open();
    expect(open().guestSecret).toBe(guestSecret);
  });
});

describe("changing a name", () => {
  test("gives up the old one, and only when the new one is theirs", () => {
    const names = open();
    names.claim(ANNA, "club", yes);
    names.claim(BEN, "court", yes);
    for (const [wanted, why] of [["court", "taken"], ["www", "bad"], ["x", "bad"]] as const) {
      expect(names.claim(ANNA, wanted, yes)).toEqual({ ok: false, why });
      expect(names.nameOf(ANNA)).toBe("club");
      expect(names.holderOf("club")).toEqual(ANNA);
    }
    expect(names.claim(ANNA, "tennis", yes)).toEqual({ ok: true, name: "tennis" });
    expect(names.holderOf("club")).toBeUndefined();
    expect(names.holderOf("tennis")).toEqual(ANNA);
  });

  test("the old one is closed to others for 90 days, and then free", () => {
    const names = open();
    names.claim(ANNA, "club", yes);
    names.claim(ANNA, "tennis", yes);
    world.now += GIVEN_UP_CLOSED_MS - 1;
    expect(names.claim(BEN, "club", yes)).toEqual({ ok: false, why: "taken" });
    world.now += 1;
    expect(names.claim(BEN, "club", yes)).toEqual({ ok: true, name: "club" });
    expect(GIVEN_UP_CLOSED_MS).toBe(90 * DAY);
  });

  test("its last holder may take it back in that time, also after a restart", () => {
    open().claim(ANNA, "club", yes);
    open().claim(ANNA, "tennis", yes);
    const names = open();
    expect(names.claim(ANNA, "club", () => false)).toEqual({ ok: true, name: "club" });
    expect(names.holderOf("tennis")).toBeUndefined();
    expect(names.claim(BEN, "tennis", yes)).toEqual({ ok: false, why: "taken" });
  });

  test("two who want each other's name at the same moment both keep what they have", () => {
    const names = open();
    names.claim(ANNA, "club", yes);
    names.claim(BEN, "court", yes);
    expect([names.claim(ANNA, "court", yes), names.claim(BEN, "club", yes)]).toEqual([{ ok: false, why: "taken" }, { ok: false, why: "taken" }]);
    expect([names.nameOf(ANNA), names.nameOf(BEN)]).toEqual(["club", "court"]);
  });

  test("nobody closes many names by changing often", () => {
    const names = open();
    const wanted = ["one", "two", "three", "four", "five", "six"].map((n) => `${n}-name`);
    const done = wanted.map((name) => names.claim(ANNA, name, yes));
    expect(done.filter((d) => d.ok)).toHaveLength(MAX_GIVEN_UP + 1);
    expect(done.at(-1)).toEqual({ ok: false, why: "changed_often" });
    // One of those can come back: that closes no further name.
    expect(names.claim(ANNA, "one-name", yes).ok).toBe(true);
    expect(names.claim(ANNA, "two-name", yes).ok).toBe(true);
    world.now += GIVEN_UP_CLOSED_MS;
    expect(names.claim(ANNA, "six-name", yes).ok).toBe(true);
  });
});

describe("a name nobody uses any more", () => {
  test("a server that has not come by for a year loses it to whoever asks next, and not before", () => {
    const names = open();
    names.claim(ANNA, "club", yes);
    world.now += UNHEARD_MS - 1;
    expect(names.claim(BEN, "club", yes).ok).toBe(false);
    names.seen(ANNA);
    world.now += UNHEARD_MS - 1;
    expect(names.claim(BEN, "club", yes).ok).toBe(false);
    world.now += 1;
    expect(names.claim(BEN, "club", yes).ok).toBe(true);
    expect(names.nameOf(ANNA)).toBeUndefined();
  });

  test("it is still theirs when they come back before anybody asked", () => {
    const names = open();
    names.claim(ANNA, "club", yes);
    world.now += 2 * UNHEARD_MS;
    expect(names.holderOf("club")).toEqual(ANNA);
    names.seen(ANNA);
    expect(names.claim(BEN, "club", yes).ok).toBe(false);
  });

  test("an account keeps its name without coming by", () => {
    const names = open();
    names.claim(CARL, "studio", yes);
    world.now += 3 * UNHEARD_MS;
    expect(names.claim(BEN, "studio", yes)).toEqual({ ok: false, why: "taken" });
  });
});

describe("taken offline by us", () => {
  const note = { at: 1, note: "phishing" };

  test("the name leads nowhere and is nobody else's to have, and its holder may choose another", () => {
    const names = open();
    names.claim(ANNA, "club", yes);
    world.offline = { names: [{ name: "club", ...note }], holders: [] };
    expect(names.holderOf("club")).toBeUndefined();
    expect(names.offlineFor(ANNA)).toBe("offline");
    expect(names.claim(ANNA, "club", yes)).toEqual({ ok: false, why: "offline" });
    expect(names.claim(BEN, "club", yes)).toEqual({ ok: false, why: "taken" });
    expect(names.claim(ANNA, "tennis", yes)).toEqual({ ok: true, name: "tennis" });
    expect(names.offlineFor(ANNA)).toBeNull();
    world.now += 10 * UNHEARD_MS;
    expect(names.claim(BEN, "club", yes)).toEqual({ ok: false, why: "taken" });
    expect(names.claim(ANNA, "club", yes)).toEqual({ ok: false, why: "taken" });
  });

  test("with its holder, they may have no other name either", () => {
    const names = open();
    names.claim(ANNA, "club", yes);
    world.offline = { names: [{ name: "club", ...note }], holders: [{ holder: ANNA, name: "club", ...note }] };
    expect(names.offlineFor(ANNA)).toBe("blocked");
    for (const wanted of ["club", "tennis"]) expect(names.claim(ANNA, wanted, yes)).toEqual({ ok: false, why: "blocked" });
  });

  test("a name nobody has can be taken offline too, and undoing it gives everything back", () => {
    const names = open();
    names.claim(ANNA, "club", yes);
    world.offline = { names: [{ name: "club", ...note }, { name: "bank", ...note }], holders: [] };
    expect(names.claim(BEN, "bank", yes)).toEqual({ ok: false, why: "taken" });
    world.offline = NOTHING_OFFLINE;
    expect(names.holderOf("club")).toEqual(ANNA);
    expect(names.claim(BEN, "bank", yes).ok).toBe(true);
  });
});

test("an account that moved to another id keeps its name, and its block", () => {
  open().claim({ kind: "account", account: "old#carl" }, "studio", yes);
  const names = open((account) => (account === "old#carl" ? CARL.account : account));
  expect(names.nameOf(CARL)).toBe("studio");
  world.offline = { names: [], holders: [{ holder: { kind: "account", account: "old#carl" }, name: "studio", at: 1, note: "" }] };
  expect(names.offlineFor(CARL)).toBe("blocked");
});

test("a server's key and an account of the same text are two holders", () => {
  const names = open();
  names.claim({ kind: "server", key: "same" }, "club", yes);
  expect(names.nameOf({ kind: "account", account: "same" })).toBeUndefined();
});

test("the file says nothing that is not needed", () => {
  open().claim(ANNA, "club", yes);
  const [row] = JSON.parse(readFileSync(join(dir, `${world.file}.json`), "utf-8")).names;
  expect(Object.keys(row).sort()).toEqual(["givenUpAt", "holder", "name", "seenAt", "since"]);
});

describe("what the operator writes", () => {
  const server: Holder = { kind: "server", key: "k1" };
  const names = [{ name: "club", holder: server, since: 1, seenAt: 1, givenUpAt: null }];
  const take = (name: string, owner: boolean, note = "phishing") => takenOffline({ offline: NOTHING_OFFLINE, names, name, owner, note, at: 5 });

  test("takes the name, or the name and its owner, and is undone in one step", () => {
    expect(take("club", false)).toEqual({ names: [{ name: "club", at: 5, note: "phishing" }], holders: [] });
    const both = take("club", true);
    if (typeof both === "string") throw new Error(both);
    expect(both.holders).toEqual([{ holder: server, name: "club", at: 5, note: "phishing" }]);
    expect(takenOnline(both, "club")).toEqual(NOTHING_OFFLINE);
    expect(takenOnline(both, "other")).toBeNull();
  });

  test("can close a name nobody has, but not block an owner nobody is", () => {
    expect(take("free", false)).toMatchObject({ names: [{ name: "free" }] });
    expect(take("free", true)).toBe("Nobody has the name free, so there is no owner to block.");
    expect(take("Club!", false)).toBe("Club! is no name.");
    expect(take("club", false, " ")).toBe("Write down why, with --note. Only you see it.");
  });

  test("twice keeps one entry, and adding the owner later works", () => {
    const once = take("club", false);
    if (typeof once === "string") throw new Error(once);
    expect(takenOffline({ offline: once, names, name: "club", owner: true, note: "again", at: 9 })).toEqual({
      names: [{ name: "club", at: 9, note: "again" }],
      holders: [{ holder: server, name: "club", at: 9, note: "again" }],
    });
  });
});
