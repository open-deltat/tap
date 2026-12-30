import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { CompactSign, importJWK } from "jose";
import { createNetworkCopies, serversFrom } from "../network-copies";
import { GOOD_FOR_MS, readDocument, signListing, type ListingsDocument, type NetworkListing } from "../network-listing";
import { listingsDocument, openSigningKey } from "../network-publish";
import { MAX_PER_OWNER, MAX_PER_SERVER, searchElsewhere } from "../network-search";
import { checkListing } from "../listings";
import { openBookableRegistry } from "../public-bookables";
import type { PublicFetch } from "../public-fetch";
import { MAX_LINKS, linksOn, linksTo } from "../website-links";
import { ANNA, NOW, OWNER, fakeDeltaT, tmpPath } from "./meeting-fixtures";

const BOOK = "https://book.club.example";
const CLUB = "https://tennisclub.example/";
const DAY_MS = 86_400_000;
const HOUR = 3_600_000;
const QUERY = { lat: 50.94, lon: 6.96, km: 10, kind: null, maxPriceCents: null, people: null, day: null, days: 7, from: "00:00", to: "24:00" };

const key = await openSigningKey(tmpPath("network-key"));
const otherKey = await openSigningKey(tmpPath("network-other-key"));

const listing = (change: Partial<NetworkListing> = {}): NetworkListing => ({
  address: BOOK, id: "court1", name: "Court 1", place: "Tennis club, Cologne", kind: "sport/tennis-court", lat: 50.94, lon: 6.96, timezone: "Europe/Berlin", slotMinutes: 60,
  priceCents: 2400, pricesDiffer: false, currency: "EUR", takesRequests: false, website: CLUB, owner: "owner-a", signedAt: NOW, expires: NOW + GOOD_FOR_MS,
  free: [[NOW + HOUR, NOW + 4 * HOUR, null]], ...change,
});

async function documentOf(listings: readonly unknown[], change: Partial<ListingsDocument> = {}, signWith = key) {
  const signer = await importJWK(signWith, "EdDSA");
  const { kty, crv, kid, x } = key;
  const signed = await Promise.all(listings.map((l) => signListing(l as NetworkListing, signer as CryptoKey, kid)));
  return JSON.stringify({ format: "tap-listings/1", address: BOOK, name: "Club", assistants: true, operatorsOnly: false, keys: { keys: [{ kty, crv, kid, x }] }, listings: signed, ...change } satisfies ListingsDocument);
}

/** The internet: what each address answers, changed as the test goes. */
function network(pages: Record<string, string | null>) {
  const asked: string[] = [];
  const fetchPublic: PublicFetch = async (address) => {
    asked.push(address);
    const body = pages[address];
    return typeof body === "string" ? page(address, body) : { ok: false, why: "down" };
  };
  return { pages, asked, fetchPublic };
}
const page = (address: string, body: string) => ({ ok: true, url: new URL(address), body: new TextEncoder().encode(body) }) as const;
const link = (href: string, rel = "") => `<nav><a class="b" href="${href}" ${rel && `rel="${rel}"`}>Book</a></nav>`;

async function shown(listings: readonly NetworkListing[], website: string | null, change: Partial<ListingsDocument> = {}) {
  const { fetchPublic } = network({ [`${BOOK}/.well-known/tap.json`]: await documentOf(listings, change), [CLUB]: website });
  const copies = createNetworkCopies({ servers: [BOOK], fetchPublic, now: () => NOW });
  await copies.refresh();
  return copies.states().flatMap((s) => s.shown.map((c) => c.listing.id));
}

describe("what a server publishes", () => {
  function published() {
    const registry = openBookableRegistry(tmpPath(`network_${crypto.randomUUID()}`));
    const { dt, state } = fakeDeltaT();
    const add = (id: string, owner: string, website?: string, listed = true) => {
      registry.register({ id, name: id, slotMinutes: 60, timezone: "Europe/Berlin", owner, priceCents: 2400 });
      state.resources.set(id, { id, parentId: null, name: id, capacity: 1, bufferAfter: null });
      const checked = checkListing({ kind: "sport/tennis-court", place: "Cologne", lat: 50.94, lon: 6.96, website });
      if (listed && checked.ok) registry.updateOwned(id, owner, { listing: checked.value });
    };
    return { add, registry, state, document: () => listingsDocument({ dt, registry, key, address: BOOK, name: "Club", assistants: true, operatorsOnly: true, now: () => NOW }) };
  }

  test("only calendars whose owner listed them and named a website, and it reads back as written", async () => {
    const { add, document } = published();
    add("court1", OWNER, "tennisclub.example");
    add("court2", OWNER, "https://tennisclub.example/imprint?x=1");
    add("only-here", OWNER);
    add("private", ANNA, "x.example", false);
    add("hers", ANNA, "x.example");
    const text = JSON.stringify(await document());
    expect(text).not.toContain(key.d);
    const read = await readDocument(text, BOOK, NOW);
    expect(read?.refused).toBe(0);
    expect(read?.copies.map((c) => [c.listing.id, c.listing.website])).toEqual([["court1", CLUB], ["court2", CLUB], ["hers", "https://x.example/"]]);
    const owners = read?.copies.map((c) => c.listing.owner) ?? [];
    expect(owners[0]).toBe(owners[1] ?? "");
    expect(owners[0]).not.toBe(owners[2] ?? "");
    // Who owns it stays here: neither the account nor anything it can be guessed from.
    expect(read?.copies.map((c) => c.signed).join()).not.toContain(Buffer.from("issuer.test").toString("base64url"));
    expect(read?.copies[0]?.listing.free.length).toBeGreaterThan(0);
  });

  test("published times are the ones the calendar offers, also after deltat's free time was cut by a booking", async () => {
    const { add, registry, state, document } = published();
    add("court1", OWNER, "tennisclub.example");
    // Sunday 9 to 13 in Berlin. deltat has 9:20 to 13:00 left, and 9:20 is no time of this court.
    registry.updateOwned("court1", OWNER, { week: { 0: [{ start: "09:00", end: "13:00" }] } });
    const nine = Date.UTC(2036, 0, 6, 8);
    state.free = [{ start: nine + 20 * 60_000, end: nine + 4 * HOUR }];
    const read = await readDocument(JSON.stringify(await document()), BOOK, NOW);
    expect(read?.copies[0]?.listing.free).toEqual([[nine + HOUR, nine + 4 * HOUR, null]]);
  });

  test("the signing key is made once", async () => {
    const path = tmpPath("network-again");
    expect(await openSigningKey(path)).toEqual(await openSigningKey(path));
    expect(readFileSync(path, "utf-8")).toContain('"d"');
  });

  test.each(["not a website", "localhost", "javascript:alert(1)", "https://"])("%j is refused as a website", (website) => {
    expect(checkListing({ kind: "sport/tennis-court", place: "Cologne", lat: 1, lon: 1, website }).ok).toBe(false);
  });
});

describe("reading a server that lies", () => {
  const read = async (listings: readonly unknown[], change = {}, by = key) => (await readDocument(await documentOf(listings, change, by), BOOK, NOW))?.copies.map((c) => c.listing) ?? null;

  test.each([
    ["signed with a key it does not name", listing(), otherKey],
    ["for another server", listing({ address: "https://somebody.else.example" }), key],
    ["that ran out", listing({ expires: NOW - 1 }), key],
    ["signed tomorrow", listing({ signedAt: NOW + DAY_MS, expires: NOW + 2 * DAY_MS }), key],
    ["with an id that is a path", listing({ id: "../../evil" }), key],
    ["in a time zone that does not exist", listing({ timezone: "Mars/Olympus" }), key],
    ["with one-minute slots, a million of them", listing({ slotMinutes: 1 }), key],
    ["with free time that ends before it starts", listing({ free: [[NOW + HOUR, NOW, null]] }), key],
    ["with room for nobody", listing({ free: [[NOW, NOW + HOUR, 0]] }), key],
    ["that does not say for how many there is room", { ...listing(), free: [[NOW, NOW + HOUR]] }, key],
    ["with a negative price", listing({ priceCents: -100 }), key],
    ["whose website is an address inside a network", listing({ website: "https://10.0.0.5/" }), key],
    ["with a script as its website", listing({ website: "javascript:alert(1)" }), key],
    ["that is not a listing", { hello: "world" }, key],
  ])("drops a listing %s and keeps the good one", async (_name, bad, by) => {
    const good = await documentOf([listing({ id: "good" })]);
    const badOne = JSON.parse(await documentOf([bad], {}, by)).listings;
    const both = JSON.stringify({ ...JSON.parse(good), listings: [...badOne, ...JSON.parse(good).listings] });
    const got = await readDocument(both, BOOK, NOW);
    expect(got?.copies.map((c) => c.listing.id)).toEqual(["good"]);
    expect(got?.refused).toBe(1);
  });

  test("signed text that is no JSON costs that listing only", async () => {
    const signer = await importJWK(key, "EdDSA");
    const junk = await new CompactSign(new TextEncoder().encode("not json")).setProtectedHeader({ alg: "EdDSA", kid: key.kid }).sign(signer);
    const document = JSON.parse(await documentOf([listing()]));
    const got = await readDocument(JSON.stringify({ ...document, listings: [junk, ...document.listings] }), BOOK, NOW);
    expect(got).toMatchObject({ refused: 1, copies: [{ listing: { id: "court1" } }] });
  });

  test("a changed copy fails its signature", async () => {
    const document = JSON.parse(await documentOf([listing()]));
    const [head, , signature] = document.listings[0].split(".");
    document.listings = [`${head}.${Buffer.from(JSON.stringify(listing({ priceCents: 1 }))).toString("base64url")}.${signature}`];
    expect((await readDocument(JSON.stringify(document), BOOK, NOW))?.copies).toEqual([]);
  });

  test("good for a year is good for an hour, and names lose their tricks", async () => {
    const [got] = (await read([listing({ expires: NOW + 365 * DAY_MS, name: "Court\n\u202e1  \u0007" })])) ?? [];
    expect(got?.expires).toBe(NOW + GOOD_FOR_MS);
    expect(got?.name).toBe("Court 1");
  });

  test.each([
    ["speaks for another address", { address: "https://other.example" }],
    ["is of another format", { format: "tap-listings/9" }],
    ["has too many listings", { listings: Array.from({ length: 2_001 }, () => "x") }],
    ["has no key", { keys: { keys: [] } }],
  ])("a document that %s is not read at all", async (_name, change) => {
    expect(await readDocument(JSON.stringify({ ...JSON.parse(await documentOf([listing()])), ...change }), BOOK, NOW)).toBeNull();
  });
  test.each(["", "<html>", "null", "[]", "{}"])("nor is %j", async (body) => expect(await readDocument(body, BOOK, NOW)).toBeNull());
});

describe("an invented owner with a real club's name", () => {
  test("the club that links to its booking page is shown, with its other courts", async () => {
    expect(await shown([listing(), listing({ id: "court2" })], link(`${BOOK}/b/court1`))).toEqual(["court1", "court2"]);
  });
  test("a link to the front page is enough only where nobody but the operators sets up calendars", async () => {
    const both = [listing(), listing({ id: "court2", owner: "owner-b" })];
    expect(await shown(both, link(BOOK), { operatorsOnly: true })).toEqual(["court1", "court2"]);
    // A stranger is the only owner so far on a server that anybody may use, and names a website that
    // links to that server for reasons of its own.
    expect(await shown([listing()], link(BOOK), { operatorsOnly: false })).toEqual([]);
  });

  test.each([
    ["the club's website says nothing about the server", "<h1>Welcome</h1>"],
    ["the club's website does not answer", null],
    ["the link is in a comment that visitors write", link(`${BOOK}/b/court1`, "ugc nofollow")],
    ["the link is in an advertisement", link(`${BOOK}/b/court1`, "sponsored")],
    ["the address is only written, not linked", `${BOOK}/b/court1`],
    ["the link is commented out", `<!-- ${link(`${BOOK}/b/court1`)} -->`],
    ["the link only passes the address on", link(`https://tennisclub.example/out?to=${BOOK}/b/court1`)],
    ["the link is to a name that looks alike", link("https://book.club.example.evil.example/b/court1")],
    ["the link is http", link("http://book.club.example/b/court1")],
  ])("is not shown when %s", async (_name, page) => {
    expect(await shown([listing()], page)).toEqual([]);
  });

  test("on the club's own server host, next to the real club, using the club's website", async () => {
    const fake = listing({ id: "fake", name: "Court 1", owner: "owner-b" });
    expect(await shown([listing(), fake], link(`${BOOK}/b/court1`))).toEqual(["court1"]);
  });

  test("a website that forwards to another name speaks for nobody", async () => {
    const fetchPublic: PublicFetch = async (address) =>
      address === CLUB ? page("https://parked.example/", link(`${BOOK}/b/court1`)) : page(address, await documentOf([listing()]));
    const copies = createNetworkCopies({ servers: [BOOK], fetchPublic, now: () => NOW });
    await copies.refresh();
    expect(copies.states()[0]).toMatchObject({ shown: [], withheld: [{ website: CLUB, listings: 1, why: "no link" }] });
  });

  test("a name somebody registered to look like the club's is still shown, under that name", async () => {
    const lookalike = "https://tennisclub-cologne-booking.example/";
    const { fetchPublic } = network({ [`${BOOK}/.well-known/tap.json`]: await documentOf([listing({ website: lookalike })]), [lookalike]: link(`${BOOK}/b/court1`) });
    const copies = createNetworkCopies({ servers: [BOOK], fetchPublic, now: () => NOW });
    await copies.refresh();
    expect(searchElsewhere(copies.states(), QUERY, NOW)[0]?.website).toBe("tennisclub-cologne-booking.example");
  });

  test("relative links, base-less pages and odd markup are read as a browser would", () => {
    const page = new URL("https://club.example/de/");
    const links = linksOn(`<a href="../b/x">a</a><A HREF='https://book.club.example/b/y?a=1&amp;b=2'>b</a><a href="mailto:x@y.example">c</a><a href="http://[">d</a><a>e</a>`, page).map((l) => l.href);
    expect(links).toEqual(["https://club.example/b/x", "https://book.club.example/b/y?a=1&b=2", "mailto:x@y.example"]);
    expect([...linksTo([new URL("https://book.club.example/b/y?a=1")], BOOK).ids]).toEqual(["y"]);
  });
});

describe("servers that are slow, down or huge", () => {
  test("copies of a server that went down stay until they run out, then go", async () => {
    const clock = { now: NOW };
    const net = network({ [`${BOOK}/.well-known/tap.json`]: await documentOf([listing()]), [CLUB]: link(`${BOOK}/b/court1`) });
    const copies = createNetworkCopies({ servers: [BOOK], fetchPublic: net.fetchPublic, now: () => clock.now });
    await copies.refresh();
    net.pages[`${BOOK}/.well-known/tap.json`] = null;
    clock.now += 30 * 60_000;
    await copies.refresh();
    expect(copies.states()[0]).toMatchObject({ trouble: "down", shown: [{ listing: { id: "court1" } }] });
    clock.now += 31 * 60_000;
    // Also between two reads, and without one.
    expect(searchElsewhere(copies.states(), QUERY, clock.now)).toEqual([]);
    await copies.refresh();
    expect(copies.states()[0]?.shown).toEqual([]);
  });

  test("a website that is down for a night keeps its word; one that took the link off loses it", async () => {
    const clock = { now: NOW };
    const net = network({ [CLUB]: link(`${BOOK}/b/court1`) });
    const copies = createNetworkCopies({ servers: [BOOK], fetchPublic: net.fetchPublic, now: () => clock.now });
    const readAgain = async () => {
      net.pages[`${BOOK}/.well-known/tap.json`] = await documentOf([listing({ signedAt: clock.now, expires: clock.now + GOOD_FOR_MS })]);
      await copies.refresh();
      return copies.states()[0]?.shown.length;
    };
    expect(await readAgain()).toBe(1);
    net.pages[CLUB] = null;
    clock.now += 12 * HOUR;
    expect(await readAgain()).toBe(1);
    clock.now += 4 * DAY_MS;
    expect(await readAgain()).toBe(0);
    net.pages[CLUB] = link(`${BOOK}/b/court1`);
    clock.now += 2 * HOUR;
    expect(await readAgain()).toBe(1);
    net.pages[CLUB] = "<p>new website</p>";
    clock.now += 2 * HOUR;
    expect(await readAgain()).toBe(0);
  });

  test("one that never answers does not keep the others waiting, and a search never waits at all", async () => {
    const good = await documentOf([listing()]);
    const fetchPublic: PublicFetch = async (address) => {
      if (address.startsWith("https://slow")) return new Promise(() => {});
      return page(address, address === CLUB ? link(`${BOOK}/b/court1`) : good);
    };
    const copies = createNetworkCopies({ servers: ["https://slow.example", BOOK], fetchPublic, now: () => NOW });
    void copies.refresh();
    await Bun.sleep(50);
    expect(searchElsewhere(copies.states(), QUERY, NOW)).toHaveLength(1);
  });

  test("a server cannot send this one to thousands of websites", async () => {
    const many = Array.from({ length: 500 }, (_, i) => listing({ id: `c${i}`, website: `https://victim${i}.example/` }));
    const net = network({ [`${BOOK}/.well-known/tap.json`]: await documentOf(many) });
    await createNetworkCopies({ servers: [BOOK], fetchPublic: net.fetchPublic, now: () => NOW }).refresh();
    expect(net.asked.length).toBeLessThanOrEqual(21);
  });

  test("every club on a big server gets its turn, and one that is still waiting is reported as waiting", async () => {
    const clock = { now: NOW };
    const clubs = Array.from({ length: 45 }, (_, i) => ({ id: `c${i}`, website: `https://club${i}.example/`, owner: `o${i}` }));
    const net = network(Object.fromEntries(clubs.map(({ id, website }) => [website, link(`${BOOK}/b/${id}`)])));
    const copies = createNetworkCopies({ servers: [BOOK], fetchPublic: net.fetchPublic, now: () => clock.now });
    const round = async () => {
      net.pages[`${BOOK}/.well-known/tap.json`] = await documentOf(clubs.map((c) => listing({ ...c, signedAt: clock.now, expires: clock.now + GOOD_FOR_MS })));
      await copies.refresh();
      clock.now += 5 * 60_000;
      const [state] = copies.states();
      return { shown: state?.shown.length, waiting: state?.withheld.filter((w) => w.why === "not checked yet").length };
    };
    expect(await round()).toEqual({ shown: 20, waiting: 25 });
    expect(await round()).toEqual({ shown: 40, waiting: 5 });
    // From here on all of them stay, also while the first ones are asked again.
    for (let i = 0; i < 30; i++) expect(await round()).toEqual({ shown: 45, waiting: 0 });
  });

  const stateOf = (address: string, shown: readonly NetworkListing[]) =>
    ({ address, name: "Club", assistants: true, shown: shown.map((l) => ({ signed: "", listing: l })), withheld: [], refused: 0, readAt: NOW, trouble: null });
  const near = stateOf("https://next.example", [listing({ id: "next", address: "https://next.example", lat: 50.95 })]);

  test("one owner's thousand courts, each with a website of its own, fill five places", () => {
    const flood = Array.from({ length: 1_000 }, (_, i) => listing({ id: `c${i}`, website: `https://s${i}.evil.example/` }));
    const started = performance.now();
    const hits = searchElsewhere([stateOf(BOOK, [...flood, listing({ id: "honest", owner: "owner-b", lat: 50.945 })]), near], QUERY, NOW);
    expect(hits.map((h) => h.listing.id).slice(MAX_PER_OWNER)).toEqual(["honest", "next"]);
    expect(performance.now() - started).toBeLessThan(500);
  });

  test("a server that makes up a new owner for each listing does not fill the page either", () => {
    const flood = Array.from({ length: 1_000 }, (_, i) => listing({ id: `c${i}`, owner: `o${i}` }));
    const hits = searchElsewhere([stateOf(BOOK, flood), near], QUERY, NOW);
    expect(hits.map((h) => h.listing.id).slice(MAX_PER_SERVER)).toEqual(["next"]);
  });

  test("how much there is to look at is not up to the server that wrote it", async () => {
    const FAR = 8.64e15;
    const free = async (spans: [number, number][], slotMinutes = 15) =>
      (await readDocument(await documentOf([listing({ free: spans.map(([start, end]) => [start, end, null]), slotMinutes })]), BOOK, NOW))?.copies[0]?.listing.free;
    const until = NOW + 14 * DAY_MS;
    expect(await free([[NOW, FAR]])).toEqual([[NOW, until, null]]);
    // Open since 1970: cut without moving where its slots begin.
    const [[start = 0] = []] = (await free([[10 * 60_000, FAR]])) ?? [];
    expect((start - 10 * 60_000) % (15 * 60_000)).toBe(0);
    expect(NOW - start).toBeLessThan(15 * 60_000);
    expect(await free([[0, NOW], [until, FAR]])).toEqual([]);
    // Two weeks, fifteen hundred times over.
    expect(await free(Array.from({ length: 1_500 }, () => [NOW, FAR]))).toBeUndefined();

    const endless = await readDocument(await documentOf(Array.from({ length: 200 }, (_, i) => listing({ id: `c${i}`, slotMinutes: 15, free: [[0, FAR, null]] }))), BOOK, NOW);
    const started = performance.now();
    expect(searchElsewhere([stateOf(BOOK, endless?.copies.map((c) => c.listing) ?? [])], { ...QUERY, from: "10:01", to: "10:10" }, NOW)).toEqual([]);
    expect(performance.now() - started).toBeLessThan(500);
    expect(linksOn("<a href=/>".repeat(MAX_LINKS * 2), new URL(CLUB))).toHaveLength(MAX_LINKS);
  });
});

describe("a place on another server, in a search", () => {
  const state = { address: BOOK, name: "Club", assistants: true, shown: [{ signed: "", listing: listing() }], withheld: [], refused: 0, readAt: NOW, trouble: null };
  const find = (change = {}) => searchElsewhere([state], { ...QUERY, ...change }, NOW);

  test("goes to its owner's server, with the price that was seen", () => {
    const [hit] = find();
    expect(hit).toMatchObject({ server: "book.club.example", website: "tennisclub.example", assistantsAt: `${BOOK}/mcp` });
    expect(hit?.bookingLink).toBe(`${BOOK}/b/court1?day=2036-01-05&seen=2400EUR`);
    expect(hit?.slots.map((s) => s.start)).toEqual([NOW + HOUR, NOW + 2 * HOUR, NOW + 3 * HOUR]);
  });

  test("for eight people it names only the times with room for eight, and takes the number along", () => {
    const [ten, two, six] = [NOW + HOUR, NOW + 2 * HOUR, NOW + 3 * HOUR];
    const restaurant = listing({ kind: "food/restaurant-table", free: [[ten, two, 10], [two, six, 2], [six, six + HOUR, 8]] });
    const search = (people: number | null) => searchElsewhere([{ ...state, shown: [{ signed: "", listing: restaurant }] }], { ...QUERY, people }, NOW);
    expect(search(8)[0]?.slots.map((s) => [s.start, s.people])).toEqual([[ten, 10], [six, 8]]);
    expect(search(8)[0]?.bookingLink).toContain("people=8");
    expect(search(11)).toEqual([]);
    expect(search(null)[0]?.slots).toHaveLength(3);
    // A court does not say how many it is for, so it stays in, and its page is not asked for a number.
    expect(find({ people: 8 })[0]?.bookingLink).not.toContain("people");
  });

  test.each([
    ["too far", { lat: 48.1, lon: 11.6 }],
    ["too dear", { maxPriceCents: 2_000 }],
    ["another kind", { kind: "food" }],
    ["another day", { day: "2036-01-09", days: 1 }],
    ["other hours", { from: "18:00" }],
  ])("is left out when it is %s", (_name, change) => expect(find(change)).toEqual([]));
});

test("the list of servers takes addresses only, and never this server itself", () => {
  expect(serversFrom(" https://a.example, https://a.example/ ,https://me.example", "https://me.example")).toEqual(["https://a.example"]);
  expect(serversFrom("", null)).toEqual([]);
  expect(() => serversFrom("http://a.example", null)).toThrow("NETWORK_SERVERS");
  expect(() => serversFrom("https://10.0.0.1", null)).toThrow();
});
