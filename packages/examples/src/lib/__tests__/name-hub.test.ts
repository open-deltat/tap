import { afterEach, describe, expect, test } from "bun:test";
import { changeName } from "../name-link";
import { NOTHING_OFFLINE } from "../name-registry";
import { VERSION, signProof, type AnyAnswer, type Ask } from "../name-wire";
import { answering, newKey, owner, rogue, startSite, until, type Site } from "./name-fixtures";
import type { HubLimits } from "../name-hub";

const HOLD = "01KDQ0000000000000000000HH";
const TABLE = "01KDQ0000000000000000000AB";
const GUEST = "g".repeat(43);
const T = Date.now() + 86_400_000;
const seen = { amountCents: 0, currency: "EUR" };
const hold: Extract<Ask, { kind: "hold" }> = { kind: "hold", guest: GUEST, ids: [TABLE], start: T, end: T + 3_600_000 };
const book: Extract<Ask, { kind: "book" }> = { kind: "book", guest: GUEST, id: TABLE, holdId: HOLD, name: "Anna", email: null, answers: {}, seen };
const booked: AnyAnswer = { kind: "booked", bookingId: HOLD, calendarUid: "ref_abc@deltat", title: "Table 4" };
const opening = { from: 0, until: T + 365 * 86_400_000, full: [] };

const open: (() => void)[] = [];
afterEach(() => open.splice(0).forEach((stop) => stop()));
const site = (limits: Partial<HubLimits> = {}): Site => {
  const s = startSite(limits);
  open.push(s.stop);
  return s;
};
const serve = async (...args: Parameters<typeof owner>) => {
  const o = owner(...args);
  open.push(o.stop);
  await o.open();
  return o;
};
const quick = { answerMs: { alive: 200, home: 200, calendar: 200, open: 200, day: 200, hold: 200, book: 200, release: 200, mine: 200, cancel: 200 }, backWithinMs: 600 };
const home = (name: string): AnyAnswer => ({ site: name, places: [] });

describe("taking a name", () => {
  test("the server gets the address, and guests reach it there", async () => {
    const s = site();
    const o = await serve(s, "club", () => home("The Club"));
    expect(o.state()).toEqual({ kind: "open", name: "club", address: `${s.url}/at/club` });
    expect(await s.hub().ask("club", { kind: "home" })).toEqual({ ok: true, value: { site: "The Club", places: [] } });
  });

  test("another key does not get a name that is taken, and is told why", async () => {
    const s = site();
    await serve(s, "club", () => home("The Club"));
    const thief = owner(s, "club", () => home("Thief"));
    open.push(thief.stop);
    await until(() => thief.state().kind === "refused");
    expect(thief.said.join()).toContain("not available");
    expect(await s.hub().ask("club", { kind: "home" })).toMatchObject({ value: { site: "The Club" } });
  });

  test("a signature is good for one connection, one site and one key", async () => {
    const s = site();
    const elsewhere = site();
    const mine = newKey();
    const kept: string[] = [];
    const first = await rogue(s, { key: mine, name: "club", proof: async (nonce, key) => (kept.push(await signProof(key, { at: s.url, nonce, want: "serve", name: "club" })), { v: VERSION, type: "claim", key: key.x, proof: kept[0] }) });
    first.close();
    await until(first.closed);
    const claim = (proof: string, key = mine.x) => ({ v: VERSION, type: "claim", key, proof });
    const attempts = [
      // Heard on the wire and sent again.
      await rogue(s, { proof: async () => claim(kept[0] ?? "") }),
      // Signed for another site that the owner was led to, and passed on here.
      await rogue(s, { proof: async (nonce) => claim(await signProof(mine, { at: elsewhere.url, nonce, want: "serve", name: "club" })) }),
      // Signed by somebody else.
      await rogue(s, { proof: async (nonce, other) => claim(await signProof(other, { at: s.url, nonce, want: "serve", name: "club" })) }),
      await rogue(s, { proof: async () => claim("a.b.c") }),
      await rogue(s, { proof: async () => ({ v: VERSION, type: "answer", id: 1, answer: null }) }),
    ];
    expect(attempts.map((a) => a.refusal())).toEqual(["proof", "proof", "proof", "proof", "proof"]);
    expect((await rogue(s, { proof: async () => ({ v: 2, type: "claim" }) })).refusal()).toBe("version");
    expect(await s.hub().ask("club", { kind: "home" })).toEqual({ ok: false, why: "away" });
  });

  test("a listing signed with the same key is no proof, although the key is right", async () => {
    const { CompactSign, importJWK } = await import("jose");
    const s = site();
    const r = await rogue(s, {
      proof: async (nonce, key) => {
        const said = new TextEncoder().encode(JSON.stringify({ for: "tap-name", at: s.url, nonce, want: "serve", name: "club" }));
        return { v: VERSION, type: "claim", key: key.x, proof: await new CompactSign(said).setProtectedHeader({ alg: "EdDSA", typ: "tap-listing+jws" }).sign(await importJWK(key, "EdDSA")) };
      },
    });
    expect(r.refusal()).toBe("proof");
  });

  test("of two servers with one key the first keeps the line while it lives, and the other gets it after", async () => {
    const s = site();
    const key = newKey();
    const first = await serve(s, "club", () => home("first"), key);
    const second = owner(s, "club", () => home("second"), key);
    open.push(second.stop);
    await until(() => second.state().kind === "refused");
    expect(second.said.join()).toContain("same key");
    expect(await s.hub().ask("club", { kind: "home" })).toMatchObject({ value: { site: "first" } });
    first.stop();
    await until(() => second.state().kind === "open");
    // What the first one said is still served for a second.
    await Bun.sleep(1_100);
    expect(await s.hub().ask("club", { kind: "home" })).toMatchObject({ value: { site: "second" } });
  });

  test("a server that went silent without closing makes way for itself", async () => {
    const s = site();
    const key = newKey();
    await rogue(s, { key, name: "club" });
    const back = owner(s, "club", () => home("back"), key);
    open.push(back.stop);
    await until(() => back.state().kind === "open", 8_000);
  }, 10_000);

  test("whoever connects and says nothing, or too much, is cut off", async () => {
    const s = site({ proveMs: 100 });
    const silent = new WebSocket(`${s.url.replace("http", "ws")}/names`);
    const closed = { silent: false };
    silent.onclose = () => (closed.silent = true);
    await until(() => closed.silent);
    const loud = await rogue(s, { proof: async () => "x".repeat(20_000) });
    expect(loud.closed()).toBe(true);
  });

  test("connections and new names have a limit for each address", async () => {
    const s = site({ linesPerAddress: 3, newNamesPerAddressADay: 2 });
    await serve(s, "one-club");
    await serve(s, "two-club");
    expect((await rogue(s, { name: "three-club" })).refusal()).toBe("too_many");
    // Two are on the line and one place is left, which whoever says nothing holds only for a moment.
    const third = new WebSocket(`${s.url.replace("http", "ws")}/names`);
    await until(() => third.readyState === WebSocket.OPEN);
    expect((await rogue(s, { name: "one-club" })).refusal()).toBe("crowded");
    third.close();
  });
});

describe("a name that nobody is behind", () => {
  test("says what it is: no such name, or a server that is away", async () => {
    const s = site();
    expect(await s.hub().ask("club", { kind: "home" })).toEqual({ ok: false, why: "unavailable" });
    const o = await serve(s, "club");
    o.stop();
    await until(() => true);
    await Bun.sleep(50);
    expect(await s.hub().ask("club", { kind: "home" })).toEqual({ ok: false, why: "away" });
    expect(await s.hub().ask("club", hold)).toEqual({ ok: false, why: "away" });
    expect(await s.hub().book("club", book)).toEqual({ ok: false, why: "away" });
  });
});

describe("a server that answers badly", () => {
  const cases: Record<string, unknown> = {
    nothing: null,
    markup: { site: "<img src=x onerror=alert(1)>".repeat(20), places: [] },
    "a long name": { site: "x".repeat(10_000), places: [] },
    "another shape": { ok: true },
    "too many": { site: "Club", places: Array.from({ length: 5_000 }, () => ({})) },
  };
  for (const [what, raw] of Object.entries(cases)) {
    test(`with ${what} is one that gave no answer`, async () => {
      const s = site(quick);
      await rogue(s, { say: answering(raw) });
      expect(await s.hub().ask("rogue", { kind: "home" })).toEqual({ ok: false, why: "lost" });
    });
  }

  test("what is no field of an answer never gets past here", async () => {
    const s = site(quick);
    await rogue(s, { say: answering({ site: "Club\n\u202e <b>x</b>", logo: "https://evil.example/x.png", html: "<script>", places: [{ id: TABLE, name: "A", place: null, kind: "javascript:alert(1)", slotMinutes: 60, priceCents: null, currency: "EUR", url: "https://evil.example" }] }) });
    const reply = await s.hub().ask("rogue", { kind: "home" });
    expect(JSON.stringify(reply)).not.toContain("evil.example");
    expect(JSON.stringify(reply)).not.toContain("script");
  });

  test("a calendar that was not asked for, or times beyond what anybody asks for, are no answer", async () => {
    const s = site(quick);
    const other = { id: HOLD, pickedId: null, name: "A", slotMinutes: 60, timezone: "UTC", priceCents: null, currency: "EUR", week: {}, display: "list", floor: null, asked: { email: "optional", questions: [] }, mostTogether: null, through: "here" };
    await rogue(s, { name: "wrong", say: answering(other) });
    expect(await s.hub().ask("wrong", { kind: "calendar", id: HOLD })).toMatchObject({ ok: true, value: { id: HOLD } });
    expect(await s.hub().ask("wrong", { kind: "calendar", id: TABLE })).toEqual({ ok: false, why: "lost" });
    await rogue(s, { name: "far-off", say: answering({ turnoverMinutes: 0, opening, spans: [[T, 8.64e15]] }) });
    expect(await s.hub().ask("far-off", { kind: "open", id: TABLE })).toEqual({ ok: false, why: "lost" });
    await rogue(s, { name: "seats", say: answering({ ids: [TABLE], times: [{ start: T, end: T + 1, free: [0, 1] }] }) });
    expect(await s.hub().ask("seats", { kind: "day", id: TABLE, day: "2027-01-01" })).toEqual({ ok: false, why: "lost" });
  });

  test("free times that lie across each other, out of order or longer ago than anybody asks for are no answer", async () => {
    const s = site(quick);
    const [hour, day] = [3_600_000, 86_400_000];
    const said = { spans: [] as [number, number][] };
    await rogue(s, { say: (m, send) => answering({ turnoverMinutes: 0, opening, spans: said.spans })(m, send) });
    const read = async (id: string, ...spans: [number, number][]) => {
      said.spans = spans;
      return (await s.hub().ask("rogue", { kind: "open", id: `01KDQ0000000000000000000A${id}` })).ok;
    };
    expect(await read("1", [T, T + hour], [T + hour, T + 2 * hour], [T + 5 * hour, T + 6 * hour])).toBe(true);
    // Every one of them costs the guest's browser the work for the whole span.
    expect(await read("2", ...Array.from({ length: 200 }, (): [number, number] => [T, T + 60 * day]))).toBe(false);
    expect(await read("3", [T, T + 2 * hour], [T + hour, T + 3 * hour])).toBe(false);
    expect(await read("4", [T + 5 * hour, T + 6 * hour], [T, T + hour])).toBe(false);
    expect(await read("5", [T - 60 * day, T + hour])).toBe(false);
  });

  test("an answer nobody asked for, no JSON, and a huge one end the connection", async () => {
    const s = site(quick);
    for (const [name, junk] of [["one-x", { v: VERSION, type: "answer", id: 999, answer: null }], ["two-x", "{"], ["three-x", "x".repeat(550_000)], ["four-x", { v: VERSION, type: "claim", key: "x", proof: "x" }]] as const) {
      const r = await rogue(s, { name });
      r.send(junk);
      await until(r.closed);
    }
  });

  test("answers without end run out of what a server may send in a minute", async () => {
    const s = site({ ...quick, bytesAMinute: 100_000 });
    const r = await rogue(s, { say: answering({ site: "Club", places: [], more: "x".repeat(40_000) }) });
    const replies = [];
    for (let i = 0; i < 4; i += 1) {
      replies.push(await s.hub().ask("rogue", { kind: "calendar", id: `01KDQ0000000000000000000A${i}` }));
      if (r.closed()) break;
    }
    await until(r.closed);
  });

  test("one that never answers holds up nobody else, and is asked only so much at once", async () => {
    const s = site(quick);
    await rogue(s, { name: "slow" });
    await serve(s, "club", () => home("The Club"));
    const slow = Array.from({ length: 150 }, () => s.hub().ask("slow", hold));
    const from = performance.now();
    expect((await s.hub().ask("club", { kind: "home" })).ok).toBe(true);
    expect(performance.now() - from).toBeLessThan(100);
    const why = (await Promise.all(slow)).map((r) => (r.ok ? "" : r.why));
    expect(why.filter((w) => w === "busy")).toHaveLength(50);
    expect(why.filter((w) => w === "lost")).toHaveLength(100);
  });

  test("an answer that comes too late is no reason to cut it off, and a hold in it is given back", async () => {
    const s = site(quick);
    const released: Ask[] = [];
    const o = await serve(s, "club", async (ask) => {
      if (ask.kind === "release") released.push(ask);
      if (ask.kind !== "hold") return null;
      await Bun.sleep(300);
      return { ok: true, value: { holdId: HOLD, forMs: 60_000, cancel: { kind: "always" } } };
    });
    expect(await s.hub().ask("club", hold)).toEqual({ ok: false, why: "lost" });
    await until(() => released.length > 0);
    expect(released).toEqual([{ kind: "release", id: TABLE, holdId: HOLD }]);
    expect(o.state().kind).toBe("open");
  });

  test("one that is on the line and answers nothing at all is dropped", async () => {
    const s = site({ ...quick, aliveEveryMs: 100 });
    const r = await rogue(s);
    await until(r.closed);
  });
});

describe("asking the same", () => {
  test("many people at once make one question, and a hold makes the old answer worthless", async () => {
    const s = site();
    const asked: string[] = [];
    await serve(s, "club", (ask) => (asked.push(ask.kind), ask.kind === "home" ? home("Club") : { ok: false, error: "no" }));
    await Promise.all(Array.from({ length: 50 }, () => s.hub().ask("club", { kind: "home" })));
    expect(asked).toEqual(["home"]);
    await s.hub().ask("club", hold);
    await s.hub().ask("club", { kind: "home" });
    expect(asked).toEqual(["home", "hold", "home"]);
  });
});

describe("who a guest is", () => {
  test("is another person on every server, the same after a restart, and says nothing about the account", async () => {
    const s = site();
    await serve(s, "club");
    await serve(s, "court");
    const ids = ["club", "court"].map((name) => s.hub().guestOf(name, "https://issuer.test#anna"));
    expect(new Set(ids).size).toBe(2);
    expect(ids[0]).toMatch(/^[0-9A-Za-z_-]{43}$/);
    expect(s.hub().guestOf("club", "https://issuer.test#ben")).not.toBe(ids[0]);
    await s.restart();
    expect(s.hub().guestOf("club", "https://issuer.test#anna")).toBe(ids[0] ?? "");
    expect(s.hub().guestOf("nobody", "https://issuer.test#anna")).toBeNull();
  });

  test("stays the same when the server changes its name", async () => {
    const s = site();
    const o = await serve(s, "club");
    const before = s.hub().guestOf("club", "anna");
    await changeName({ site: s.url, key: o.key, name: "tennis" });
    expect(s.hub().guestOf("tennis", "anna")).toBe(before);
  });
});

describe("a line that breaks", () => {
  test("during a hold: nobody books it, and the server gives it back", async () => {
    const s = site();
    const released: Ask[] = [];
    await serve(s, "club", async (ask) => {
      if (ask.kind === "release") released.push(ask);
      if (ask.kind !== "hold") return null;
      s.breakLines();
      await Bun.sleep(100);
      return { ok: true, value: { holdId: HOLD, forMs: 60_000, cancel: { kind: "always" } } };
    });
    expect(await s.hub().ask("club", hold)).toEqual({ ok: false, why: "lost" });
    await until(() => released.length === 1);
  });

  test("during a booking: asked again when the server is back, and the second answer counts", async () => {
    const s = site(quick);
    const asked: Ask[] = [];
    const key = newKey();
    const r = await rogue(s, { key, name: "club", say: (m) => m.ask.kind === "book" && r.close() });
    const reply = s.hub().book("club", book);
    await until(r.closed);
    await serve(s, "club", (ask) => (asked.push(ask), booked), key);
    expect(await reply).toEqual({ ok: true, value: { kind: "booked", bookingId: HOLD, calendarUid: "ref_abc@deltat", title: "Table 4" } });
    expect(asked).toEqual([book]);
  });

  test("during a booking, and the server stays away: nobody says that it is booked, and nobody says that it is not", async () => {
    const s = site(quick);
    const r = await rogue(s, { name: "club", say: (m) => m.ask.kind === "book" && r.close() });
    expect(await s.hub().book("club", book)).toEqual({ ok: false, why: "lost" });
  });

  test("a restart of delt.at: every server finds its way back by itself, under its name", async () => {
    const s = site();
    const servers = [await serve(s, "one-club", () => home("1")), await serve(s, "two-club", () => home("2")), await serve(s, "three-club", () => home("3"))];
    await s.restart(() => until(() => servers.every((o) => o.state().kind === "connecting")));
    await until(() => servers.every((o) => o.state().kind === "open"));
    expect(await Promise.all(["one-club", "two-club", "three-club"].map((n) => s.hub().ask(n, { kind: "home" })))).toMatchObject([{ value: { site: "1" } }, { value: { site: "2" } }, { value: { site: "3" } }]);
  });

  test("a line that went dead without closing is noticed by the server", async () => {
    // A site that opens the name and then never says another word.
    const mute = Bun.serve<null, never>({
      port: 0,
      hostname: "localhost",
      fetch: (req, self) => (self.upgrade(req, { data: null }) ? undefined : new Response("no")),
      websocket: {
        open: (ws) => void ws.send(JSON.stringify({ v: VERSION, type: "prove", nonce: "n" })),
        message: (ws) => void ws.send(JSON.stringify({ v: VERSION, type: "open", name: "club", address: `http://localhost:${mute.port}/at/club` })),
      },
    });
    open.push(() => void mute.stop(true));
    const o = owner({ url: `http://localhost:${mute.port}` } as Site, "club", () => null, newKey(), 300);
    open.push(o.stop);
    await o.open();
    await until(() => o.said.some((line) => line.includes("trying again")));
  });
});

describe("changing the name", () => {
  test("the server stays on the line, answers under the new name at once, and the old one leads nowhere", async () => {
    const s = site();
    const o = await serve(s, "club", () => home("The Club"));
    expect(await changeName({ site: s.url, key: o.key, name: "tennis" })).toEqual({ ok: true, name: "tennis", address: `${s.url}/at/tennis` });
    await until(() => o.state().kind === "open" && JSON.stringify(o.state()).includes("tennis"));
    expect(o.said.filter((line) => line.includes("trying again"))).toEqual([]);
    expect(await s.hub().ask("tennis", { kind: "home" })).toMatchObject({ value: { site: "The Club" } });
    expect(await s.hub().ask("club", { kind: "home" })).toEqual({ ok: false, why: "unavailable" });
    const other = owner(s, "club");
    open.push(other.stop);
    await until(() => other.state().kind === "refused");
  });

  test("to one that is taken, reserved or no name changes nothing, and says why", async () => {
    const s = site();
    const o = await serve(s, "club", () => home("The Club"));
    await serve(s, "court");
    for (const name of ["court", "www", "x", "Club"]) {
      const changed = await changeName({ site: s.url, key: o.key, name });
      expect(changed.ok).toBe(false);
      expect(changed.ok ? "" : changed.error.length).toBeGreaterThan(20);
    }
    expect(await s.hub().ask("club", { kind: "home" })).toMatchObject({ ok: true });
  });

  test("while a booking runs: it is finished, and its answer still arrives", async () => {
    const s = site();
    const o = await serve(s, "club", async (ask) => {
      if (ask.kind === "book") await Bun.sleep(200);
      return booked;
    });
    const reply = s.hub().book("club", book);
    await Bun.sleep(30);
    expect((await changeName({ site: s.url, key: o.key, name: "tennis" })).ok).toBe(true);
    expect(await reply).toMatchObject({ ok: true, value: { kind: "booked" } });
  });

  test("two servers that want each other's name at the same moment both keep their own", async () => {
    const s = site();
    const [a, b] = [await serve(s, "club"), await serve(s, "court")];
    const changed = await Promise.all([changeName({ site: s.url, key: a.key, name: "court" }), changeName({ site: s.url, key: b.key, name: "club" })]);
    expect(changed.map((c) => c.ok)).toEqual([false, false]);
    expect([s.hub().names.holderOf("club"), s.hub().names.holderOf("court")]).toEqual([{ kind: "server", key: a.key.x }, { kind: "server", key: b.key.x }]);
  });

  test("when delt.at cannot be reached, the owner hears that nothing was changed", async () => {
    const s = site();
    s.stop();
    expect(await changeName({ site: s.url, key: newKey(), name: "tennis" })).toMatchObject({ ok: false, error: expect.stringContaining("nothing was changed") });
  });

  test("a change survives a restart on both sides", async () => {
    const s = site();
    const o = await serve(s, "club", () => home("The Club"));
    await changeName({ site: s.url, key: o.key, name: "tennis" });
    o.stop();
    await s.restart();
    // Its setting still says the first name.
    const again = await serve(s, "club", () => home("The Club"), o.key);
    expect(again.state()).toMatchObject({ kind: "open", name: "tennis" });
  });
});

describe("taking a name offline", () => {
  const entry = { at: 1, note: "phishing kit" };

  test("closes the line at once, tells the server without the note, and keeps it out until it is undone", async () => {
    const s = site();
    const o = await serve(s, "club", () => home("The Club"));
    s.offline = { names: [{ name: "club", ...entry }], holders: [] };
    expect(await s.hub().ask("club", { kind: "home" })).toEqual({ ok: false, why: "unavailable" });
    await until(() => o.state().kind === "refused");
    expect(o.state()).toEqual({ kind: "refused", why: "offline" });
    expect(o.said.join()).not.toContain("phishing");
    await s.restart();
    await Bun.sleep(150);
    expect(await s.hub().ask("club", { kind: "home" })).toEqual({ ok: false, why: "unavailable" });
    expect((await changeName({ site: s.url, key: o.key, name: "tennis" })).ok).toBe(true);
    await o.open();
    s.offline = NOTHING_OFFLINE;
    expect((await changeName({ site: s.url, key: o.key, name: "club" })).ok).toBe(true);
  });

  test("with the server's key: no other name either", async () => {
    const s = site();
    const o = await serve(s, "club");
    s.offline = { names: [{ name: "club", ...entry }], holders: [{ holder: { kind: "server", key: o.key.x }, name: "club", ...entry }] };
    await until(() => o.state().kind === "refused");
    expect(await changeName({ site: s.url, key: o.key, name: "tennis" })).toMatchObject({ ok: false, error: expect.stringContaining("does not lend") });
    s.offline = NOTHING_OFFLINE;
    await o.open();
    expect(o.state()).toMatchObject({ name: "club" });
  });

  test("the same key written another way is not somebody else", async () => {
    const s = site();
    const o = await serve(s, "club");
    s.offline = { names: [{ name: "club", ...entry }], holders: [{ holder: { kind: "server", key: o.key.x }, name: "club", ...entry }] };
    // The last of the 43 characters has two bits that belong to no byte of the key.
    const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    const last = letters.indexOf(o.key.x.at(-1) ?? "");
    for (const more of [1, 2, 3]) {
      const key = o.key.x.slice(0, -1) + letters[last + more];
      expect(Buffer.from(key, "base64url").equals(Buffer.from(o.key.x, "base64url"))).toBe(true);
      const again = await rogue(s, { proof: async (nonce) => ({ v: VERSION, type: "claim", key, proof: await signProof(o.key, { at: s.url, nonce, want: "serve", name: "tennis" }) }) });
      expect(again.refusal()).toBeOneOf(["blocked", "proof"]);
    }
    expect(s.hub().names.holderOf("tennis")).toBeUndefined();
  });

  test("while a guest books: they are not told that it is booked", async () => {
    const s = site(quick);
    await serve(s, "club", async () => (await Bun.sleep(1_500), booked));
    const reply = s.hub().book("club", book);
    s.offline = { names: [{ name: "club", ...entry }], holders: [] };
    expect(await reply).toEqual({ ok: false, why: "lost" });
  });
});
