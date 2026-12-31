import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { VerifiedPrincipal } from "@open-deltat/mcp";
import { unzipSync } from "fflate";
import { createAccountNames } from "../account-names";
import { bearerToken, handleMcpRequest, protectedResourceMetadata } from "../mcp-endpoint";
import { NOTHING_OFFLINE, openNameRegistry } from "../name-registry";
import { NAME_IS_LENT } from "../name-rules";
import { createRateLimiter } from "../rate-limit";
import { METADATA_URL, call, connect, endpoint } from "./mcp-fixtures";
import { ANNA, BEN, OWNER, T, annaContact } from "./meeting-fixtures";
import { BOOKING_BASE, STRANGER } from "./pass-fixtures";
import { PASS_NOT_VALID } from "../booking-pass-service";
import { DEFAULT_RULES } from "../booking-rules";
import { calendarGuide } from "../calendar-guide";
import { ALL_EXAMPLE_IDS } from "../../examples/config";

// What the hosted endpoint answers. How it is served and who the callers are is in mcp-fixtures.ts.

const post = (headers: Record<string, string> = {}) =>
  new Request("https://delt.at/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });

describe("who gets in", () => {
  test("no token: 401 pointing at the metadata, so a client knows where to sign the person in", async () => {
    const res = await handleMcpRequest(post(), endpoint().deps);
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe(`Bearer resource_metadata="${METADATA_URL}"`);
  });

  test("a token that does not verify: 401 saying so", async () => {
    const res = await handleMcpRequest(post({ authorization: "Bearer forged" }), endpoint().deps);
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain('error="invalid_token"');
  });

  test("sign-in not configured: the endpoint does not exist", async () => {
    expect((await handleMcpRequest(post({ authorization: "Bearer anna" }), endpoint({ verify: null }).deps)).status).toBe(404);
  });

  test("GET is refused with 405: this server never pushes messages", async () => {
    const res = await handleMcpRequest(new Request("https://delt.at/mcp", { headers: { authorization: "Bearer anna" } }), endpoint().deps);
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("POST");
  });

  test("a signed-in caller over the limit gets 429 with a Retry-After", async () => {
    const { deps } = endpoint({ limiter: createRateLimiter({ limit: 1, windowMs: 60_000 }) });
    await handleMcpRequest(post({ authorization: "Bearer anna" }), deps);
    const res = await handleMcpRequest(post({ authorization: "Bearer anna" }), deps);
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  test("the bearer scheme is read case-insensitively and nothing else counts as a token", () => {
    expect(bearerToken("Bearer abc")).toBe("abc");
    expect(bearerToken("bearer abc")).toBe("abc");
    for (const header of [null, "", "Bearer", "Bearer   ", "Basic abc", "abc"]) expect(bearerToken(header)).toBeNull();
  });

  test("the metadata names this resource and the issuer that signs people in", () => {
    expect(protectedResourceMetadata("https://delt.at", "https://auth.example")).toMatchObject({
      resource: "https://delt.at/mcp",
      authorization_servers: ["https://auth.example"],
    });
  });
});

describe("booking directly through MCP", () => {
  const day = new Date(T).toISOString().slice(0, 10);
  const start = new Date(T).toISOString();
  /** A bar of 12 stools, so one account may hold three at a time. */
  async function bar() {
    const { deps, meetings } = endpoint();
    const owner = await connect(deps, "owner");
    const made = await call(owner, "create_calendar", {
      name: "Bar",
      timezone: "UTC",
      slot_minutes: 60,
      weekly_hours: { sunday: [{ from: "10:00", to: "12:00" }] },
      floor_plan: { width: 30, height: 10, rows: [{ name: "Stool ", seats: 12, x: 1, y: 1 }] },
    });
    if (made.isError) throw new Error(JSON.stringify(made.body));
    return { deps, meetings, owner, calendar_id: String(made.body.calendar_id) };
  }

  test("three stools in one go: held together, booked together, one entry, one cancel", async () => {
    const { deps, meetings, calendar_id } = await bar();
    const anna = await connect(deps, "anna");
    const found = await call(anna, "find_free_times", { calendar_id, day });
    expect(found.body).toMatchObject({ times: [{ start }, { start: new Date(T + 3_600_000).toISOString() }] });

    const held = await call(anna, "hold_time", { calendar_id, start, tables_or_seats: ["stool 1", "Stool 2", "Stool 3"] });
    expect(held.body).toMatchObject({ booked: false, price: "free", price_cents: 0, written_by_owner: { calendar: "Bar" } });
    expect((await call(anna, "my_bookings", {})).body).toEqual({ bookings: [] });
    const booked = await call(anna, "book_held_time", { hold_id: held.body.hold_id, expected_price_cents: 0 });
    expect(booked.body).toMatchObject({ booked: true });
    // The owner sees who; deltat, which anybody may read, does not.
    expect(await meetings.details.get(String(booked.body.booking_id))).toMatchObject({ account: ANNA, name: annaContact.name, email: annaContact.email });
    expect(meetings.state.bookings.map((b) => b.label).join()).not.toContain("Anna");
    expect((await call(anna, "my_bookings", {})).body).toMatchObject({
      bookings: [{ booking_id: booked.body.booking_id, written_by_owner: "Bar, Stool 1, Stool 2, Stool 3", can_cancel: true }],
    });
    expect((await call(await connect(deps, "stranger"), "cancel_my_booking", { booking_id: booked.body.booking_id })).isError).toBe(true);
    expect(meetings.state.cancelled).toEqual([]);
    expect((await call(anna, "cancel_my_booking", { booking_id: booked.body.booking_id })).body).toEqual({ cancelled: true });
    expect(meetings.state.cancelled).toHaveLength(3);
  });

  test("a hold is its owner's: nobody else books it or gives it back", async () => {
    const { deps, calendar_id } = await bar();
    const anna = await connect(deps, "anna");
    const stranger = await connect(deps, "stranger");
    const held = await call(anna, "hold_time", { calendar_id, start, tables_or_seats: ["Stool 1"] });
    const hold_id = held.body.hold_id;
    expect((await call(stranger, "book_held_time", { hold_id, expected_price_cents: 0, your_name: "Mallory" })).body.message).toContain("not open");
    expect((await call(stranger, "release_held_time", { hold_id })).isError).toBe(true);
    expect((await call(anna, "release_held_time", { hold_id })).body).toEqual({ released: true });
    expect((await call(anna, "book_held_time", { hold_id, expected_price_cents: 0 })).body.message).toContain("not open");
  });

  test("a price that rose since the search or since the hold is refused until the person agrees to it", async () => {
    const { deps, meetings } = endpoint();
    const anna = await connect(deps, "anna");
    const costs = (priceCents: number) => meetings.registry.updateOwned("cal2", BEN, { priceCents });
    const hold = (cents: number) => call(anna, "hold_time", { calendar_id: "cal2", start, expected_price_cents: cents });
    costs(2_600);
    expect((await hold(2_400)).body.message).toContain("expected_price_cents 2600");
    expect(meetings.state.placed).toEqual([]);
    const held = await hold(3_000);
    expect(held.body).toMatchObject({ price_cents: 2_600 });
    costs(9_900);
    const book = (cents: number) => call(anna, "book_held_time", { hold_id: held.body.hold_id, expected_price_cents: cents });
    expect((await book(2_600)).body.message).toContain("expected_price_cents 9900");
    expect(meetings.state.bookings).toEqual([]);
    expect((await book(9_900)).body).toMatchObject({ booked: true });
  });

  test("thirty holds at once from one account leave it with two", async () => {
    const { deps, meetings } = endpoint();
    const anna = await connect(deps, "anna");
    const starts = Array.from({ length: 30 }, (_, i) => new Date(T + i * 1_800_000).toISOString());
    const answers = await Promise.all(starts.map((at) => call(anna, "hold_time", { calendar_id: "cal2", start: at })));
    expect(answers.filter((a) => !a.isError).length).toBeLessThanOrEqual(2);
    expect(meetings.state.placed.length).toBeLessThanOrEqual(2);
  });

  test("agents of many made-up accounts at one address share its forty holds an hour, and the owner's is exempt", async () => {
    const made = (token: string): VerifiedPrincipal => ({ principalId: `site#${token}`, tenant: "public", scopes: [], iss: "site", sub: token });
    const { deps } = endpoint({ verify: async (token) => made(token) }, true);
    const wanted = { calendar_id: "cal2", start };
    const refusals: unknown[] = [];
    for (let i = 0; i < 45; i += 1) {
      const agent = await connect(deps, `fake${i}`);
      const held = await call(agent, "hold_time", wanted);
      if (held.isError) refusals.push(held.body.message);
      else await call(agent, "release_held_time", { hold_id: held.body.hold_id });
    }
    expect(refusals).toEqual(Array(5).fill("Too many holds just now. Try again later."));
    const theirs = await connect({ ...deps, verify: async () => ({ ...made("ben"), principalId: BEN }) }, "ben");
    expect(await call(theirs, "hold_time", wanted)).toMatchObject({ isError: false });
  });

  test("a wrong name, too many, none, twice the same, or a time nobody offers: refused, and nothing is held", async () => {
    const { deps, meetings, calendar_id } = await bar();
    const anna = await connect(deps, "anna");
    const refusals = [
      { tables_or_seats: ["Stool 99"] },
      { tables_or_seats: ["Stool 1", "Stool 2", "Stool 3", "Stool 4"] },
      { tables_or_seats: ["Stool 1", "STOOL 1 "] },
      { tables_or_seats: [] },
      {},
      { tables_or_seats: ["Stool 1"], start: "yesterday" },
      { tables_or_seats: ["Stool 1"], start: new Date(T + 13 * 60_000).toISOString() },
      { tables_or_seats: ["Stool 1"], calendar_id: "nowhere" },
    ];
    for (const args of refusals) expect({ args, isError: (await call(anna, "hold_time", { calendar_id, start, ...args })).isError }).toEqual({ args, isError: true });
    expect(meetings.state.placed).toEqual([]);
  });

  test("a calendar that takes requests is not booked past its owner, and one without a plan takes no names", async () => {
    const { deps, meetings } = endpoint();
    const anna = await connect(deps, "anna");
    expect((await call(anna, "find_free_times", { calendar_id: "cal1", day })).isError).toBe(true);
    expect((await call(anna, "hold_time", { calendar_id: "cal1", start })).isError).toBe(true);
    expect((await call(anna, "hold_time", { calendar_id: "cal2", start, tables_or_seats: ["Table 1"] })).isError).toBe(true);
    expect(meetings.state.placed).toEqual([]);
    const held = await call(anna, "hold_time", { calendar_id: "cal2", start });
    expect((await call(anna, "book_held_time", { hold_id: held.body.hold_id, expected_price_cents: 0 })).body).toMatchObject({ booked: true });
  });

  test("a sign-in without a name: the person's agent says it", async () => {
    const { deps } = endpoint();
    const nameless = await connect(deps, "nameless");
    const held = await call(nameless, "hold_time", { calendar_id: "cal2", start });
    const hold_id = held.body.hold_id;
    expect(await call(nameless, "book_held_time", { hold_id, expected_price_cents: 0 })).toMatchObject({ isError: true, body: { message: expect.stringContaining("your_name") } });
    expect((await call(nameless, "book_held_time", { hold_id, expected_price_cents: 0, your_name: "Nora" })).body).toMatchObject({ booked: true });
  });
});

describe("finding a calendar through MCP", () => {
  const here = { latitude: 50.94, longitude: 6.96 };
  const court = { calendar_id: "cal1", kind: "sport/tennis-court", place: "Court 1, Cologne", ...here };

  test("the owner lists a calendar, a stranger's agent finds it with its free times, and the owner takes it out again", async () => {
    const { deps } = endpoint();
    const owner = await connect(deps, "owner");
    const stranger = await connect(deps, "stranger");
    expect((await call(stranger, "search_bookable", here)).body).toMatchObject({ results: [], farther_away: 0 });

    const listed = await call(owner, "list_calendar_in_search", court);
    expect(listed.body).toMatchObject({ search_listing: { kind: "sport/tennis-court", place: "Court 1, Cologne", ...here } });

    const day = new Date(T).toISOString().slice(0, 10);
    const found = await call(stranger, "search_bookable", { ...here, kind: "sport", day, from: "11:00", to: "12:00" });
    expect(found.isError).toBe(false);
    expect(found.body.results).toEqual([
      expect.objectContaining({
        calendar_id: "cal1",
        written_by_owner: { name: "Simon's week", place: "Court 1, Cologne" },
        distance_km: 0,
        price_per_slot: "free",
        booking_link: `${BOOKING_BASE}/b/cal1`,
        more_free_times: 0,
        free: [
          expect.objectContaining({ start: new Date(T).toISOString() }),
          expect.objectContaining({ start: new Date(T + 30 * 60_000).toISOString() }),
        ],
      }),
    ]);

    expect((await call(owner, "remove_calendar_from_search", { calendar_id: "cal1" })).body).toMatchObject({ search_listing: null });
    expect((await call(stranger, "search_bookable", here)).body).toMatchObject({ results: [] });
  });

  test("nobody lists or unlists someone else's calendar", async () => {
    const { deps, meetings } = endpoint();
    const anna = await connect(deps, "anna");
    expect((await call(anna, "list_calendar_in_search", court)).isError).toBe(true);
    await call(await connect(deps, "owner"), "list_calendar_in_search", court);
    expect((await call(anna, "remove_calendar_from_search", { calendar_id: "cal1" })).isError).toBe(true);
    expect(meetings.registry.get("cal1")?.listing).not.toBeNull();
  });

  test("a question out of bounds is refused with what to change", async () => {
    const client = await connect(endpoint().deps, "anna");
    const refused = await call(client, "search_bookable", { ...here, within_km: 5_000 });
    expect(refused).toMatchObject({ isError: true, body: { error: "REFUSED", message: "Search at most 100 km around." } });
  });
});

describe("bringing an old calendar over through MCP", () => {
  const day = (n: number) => new Date(T + n * 86_400_000).toISOString().slice(0, 10);
  const booking = (n: number, hour: number, name: string, room: string) => ({ start: `${day(n)} ${hour}:00`, end: `${day(n)} ${hour + 1}:00`, name, room });
  const rows = Array.from({ length: 10 }, (_, n) => ({ ...booking(n + 1, 10, `Guest Number${n}`, `Court ${(n % 2) + 1}`), from_rows: [n + 1] }));
  const table = { rows, rows_in_old_table: 10 };

  test("one call shows what was understood, a second makes it closed, and only switch_import opens it", async () => {
    const { deps, meetings } = endpoint();
    const client = await connect(deps, "stranger");
    const asked = await call(client, "import_calendar", table);
    expect(asked.body).toMatchObject({ created: false, questions: [{ ask: "zone" }] });

    const seen = await call(client, "import_calendar", { ...table, timezone: "Europe/Berlin" });
    expect(seen.body).toMatchObject({ created: false, understood: { bookings: 10, split_by: "room", as: "calendars", slot_minutes: 60 } });
    expect(meetings.registry.listOwned(STRANGER)).toEqual([]);

    const made = await call(client, "import_calendar", { ...table, timezone: "Europe/Berlin", create: true });
    expect(made.body).toMatchObject({ created: true, import: { open: false, calendars: [{ name: "Court 1" }, { name: "Court 2" }] } });
    // Nothing here is in question, so nobody's name is in the answers.
    expect(JSON.stringify([seen.body, made.body])).not.toContain("Number");

    const { import_id } = made.body.import as { import_id: string };
    expect((await call(client, "switch_import", { import_id })).isError).toBe(true);
    expect((await call(await connect(deps, "anna"), "switch_import", { import_id, nothing_changed: true })).isError).toBe(true);

    const newer = { rows: [...rows, { ...booking(3, 14, "Late Guest", "Court 1"), from_rows: [11] }], rows_in_old_table: 11 };
    const shown = await call(client, "switch_import", { import_id, ...newer });
    expect(shown.body).toMatchObject({ switched: false, seen: expect.any(String), differences: { unchanged: 10, new_in_the_old_calendar: { count: 1, which: [{ what: "Late Guest", in: "Court 1", when: expect.stringContaining("14:00") }] } } });
    const { seen: token } = shown.body as { seen: string };
    // Another table than the one that was shown.
    expect((await call(client, "switch_import", { import_id, ...table, seen: token })).body).toMatchObject({ switched: false, differences: { new_in_the_old_calendar: { count: 0 } } });
    expect((await call(client, "list_imports", {})).body).toMatchObject({ imports: [{ import_id, open: false }] });
    expect((await call(client, "switch_import", { import_id, ...newer, seen: token })).body).toMatchObject({ switched: true, import: { open: true } });
    expect((await call(client, "list_imports", {})).body).toMatchObject({ imports: [{ import_id, open: true }] });
  });

  test("a calendar goes out as one .zip, to its owner only, and its settings file comes in again", async () => {
    const { deps } = endpoint();
    const owner = await connect(deps, "owner");
    const said = await call(owner, "export_calendars", {});
    expect(said.body).toMatchObject({ file: expect.stringContaining(".zip"), calendars: [{ bookings: 0 }], download_page: "https://delt.at/dashboard" });
    const { content } = (await owner.callTool({ name: "export_calendars", arguments: { calendar_id: "cal1" } })) as { content: { type: string; resource?: { blob: string } }[] };
    const files = unzipSync(Buffer.from(content.find((c) => c.type === "resource")?.resource?.blob ?? "", "base64"));
    expect(Object.keys(files)).toHaveLength(3);

    const stranger = await connect(deps, "stranger");
    const nothing = [await call(stranger, "export_calendars", { calendar_id: "cal1" }), await call(stranger, "export_calendars", { calendar_id: "no-such" })];
    expect(nothing.map((n) => n.body)).toEqual(nothing.map(() => ({ error: "REFUSED", message: "You have no calendar like that." })));

    const text = new TextDecoder().decode(files["settings-for-deltat.json"]);
    const seen = await call(stranger, "import_calendar", { text });
    expect(seen.body).toMatchObject({ created: false, understood: { calendars: [{ bookings: 0 }] } });
    expect((await call(stranger, "import_calendar", { text, capacity: 3 })).body).toMatchObject({ error: "REFUSED" });
    expect((await call(stranger, "import_calendar", { text, create: true })).body).toMatchObject({ created: true, import: { open: false } });
  });

  test("every row the assistant left out is in the answer with its number and why", async () => {
    const client = await connect(endpoint().deps, "stranger");
    const seen = await call(client, "import_calendar", { rows, not_copied: [{ row: 11, text: "Broken Row, 16:00, 2", why: "has a length without a unit" }], rows_in_old_table: 11, timezone: "Europe/Berlin" });
    expect(seen.body).toMatchObject({
      understood: {
        not_surely_understood: { count: 1, which: [{ what: "Row 11: Broken Row, 16:00, 2", why: "has a length without a unit", copied: false }] },
        not_copied_so_can_be_booked_here: 1,
        not_surely_understood_in_short: { by_reason: [{ why: "has a length without a unit", count: 1 }] },
      },
    });
  });

  test("how many old rows became how many bookings is there for the person, and a booking for several rows is named", async () => {
    const client = await connect(endpoint().deps, "stranger");
    const one = { ...booking(1, 10, "Anna", "Court 1"), from_rows: Array.from({ length: 300 }, (_, i) => i + 1) };
    const table = { rows: [one], rows_in_old_table: 300, timezone: "Europe/Berlin" };
    const counted = { old_table: { rows: 300, rows_that_became_bookings: 300, bookings_from_them: 1, rows_left_out: 0, say_this_to_the_person: expect.stringContaining("300 of them became 1 booking") } };
    const made = await call(client, "import_calendar", { ...table, create: true });
    expect(made.body).toMatchObject({ understood: { ...counted, not_copied_so_can_be_booked_here: 0, not_surely_understood: { count: 1, which: [{ what: "Anna, for 300 old rows: 1 to 300", copied: true }] } } });
    const { import_id } = made.body.import as { import_id: string };
    expect((await call(client, "switch_import", { import_id, nothing_changed: true })).body).toMatchObject({ switched: false, differences: counted });
  });

  test("a row that is left out without a reason is refused", async () => {
    const client = await connect(endpoint().deps, "stranger");
    for (const why of ["", " ", "\u200b"]) {
      const said = await client.callTool({ name: "import_calendar", arguments: { rows, not_copied: [{ row: 11, text: "Broken Row", why }], rows_in_old_table: 11, timezone: "Europe/Berlin" } });
      expect(said.isError).toBe(true);
    }
  });

  test("rows that don't add up, a table as text and half of the three are refused with what to do", async () => {
    const client = await connect(endpoint().deps, "stranger");
    const said = async (args: Record<string, unknown>) => (await call(client, "import_calendar", { ...args, timezone: "Europe/Berlin", create: true })).body;
    expect(await said({ rows, rows_in_old_table: 13 })).toMatchObject({ error: "REFUSED", message: expect.stringContaining("3 old rows: 11 to 13.") });
    // Without its numbers a row is not even looked at.
    const unnumbered = await client.callTool({ name: "import_calendar", arguments: { rows: [booking(1, 10, "Anna", "Court 1")], rows_in_old_table: 1, timezone: "Europe/Berlin", create: true } });
    expect(unnumbered.isError).toBe(true);
    expect(JSON.stringify(unnumbered.content)).toContain("from_rows");
    expect(await said({ rows })).toMatchObject({ error: "REFUSED", message: expect.stringContaining("rows_in_old_table") });
    expect(await said({ rows_in_old_table: 3 })).toMatchObject({ error: "REFUSED", message: expect.stringContaining("go with rows") });
    expect(await said({ text: "Start,End,Name\n1,2,3" })).toMatchObject({ error: "REFUSED", message: expect.stringContaining("as rows") });
    expect(await said({ rows: [{ ...rows[0], end: "60 min" }], rows_in_old_table: 1 })).toMatchObject({ error: "REFUSED", message: expect.stringContaining("“60 min”") });
    expect((await call(client, "list_imports", {})).body).toMatchObject({ imports: [] });
  });

  test("lessons of two minutes stand out before anything is made", async () => {
    const client = await connect(endpoint().deps, "stranger");
    const short = { start: `${day(2)} 16:00`, end: `${day(2)} 16:02`, name: "Ben", room: "Court 1", from_rows: [11] };
    const seen = await call(client, "import_calendar", { rows: [...rows, short], rows_in_old_table: 11, timezone: "Europe/Berlin" });
    expect(seen.body).toMatchObject({ understood: { stands_out_shorter_than_10_minutes: { count: 1, which: [{ what: "Ben", in: "Court 1", note: "2 minutes" }] }, first_two_weeks: { count: 11 } } });
  });

  test("what is not copied is told in full, read page by page, and has to be said before it opens", async () => {
    const client = await connect(endpoint().deps, "stranger");
    const broken = Array.from({ length: 260 }, (_, n) => ({ row: 11 + n, text: `Broken ${n}, later`, why: "has no end" }));
    const long = { rows, not_copied: broken, rows_in_old_table: 270, timezone: "Europe/Berlin" };
    const made = (await call(client, "import_calendar", { ...long, create: true })).body as { import: { import_id: string }; understood: { not_surely_understood: { count: number; which: unknown[]; next_from: number } } };
    expect(made.understood.not_surely_understood).toMatchObject({ count: 260, next_from: 50 });

    const again = { import_id: made.import.import_id, nothing_changed: true };
    const page = async (from: number) => (await call(client, "switch_import", { ...again, show: { list: "not_surely_understood", from } })).body as { differences: { not_surely_understood: { which: { what: string }[]; next_from?: number } } };
    const [first, second] = [await page(0), await page(200)];
    expect([first.differences.not_surely_understood.which.length, first.differences.not_surely_understood.next_from]).toEqual([200, 200]);
    expect([second.differences.not_surely_understood.which.length, second.differences.not_surely_understood.next_from]).toEqual([60, undefined]);

    const { seen } = (await call(client, "switch_import", again)).body as { seen: string };
    expect((await call(client, "switch_import", { ...again, seen })).body).toMatchObject({ error: "REFUSED", message: expect.stringContaining("260 entries") });
    expect((await call(client, "switch_import", { ...again, seen, accept_not_copied: 260 })).body).toMatchObject({ switched: true });
  });

  test("whole days marked as free are the person's question, at the copy and for a new one at the switch", async () => {
    const client = await connect(endpoint().deps, "stranger");
    const short = (n: number) => day(n).replaceAll("-", "");
    const lesson = (n: number) => ["BEGIN:VEVENT", `UID:l${n}`, "SUMMARY:Lesson", `DTSTART:${short(n)}T090000Z`, `DTEND:${short(n)}T100000Z`, "END:VEVENT"];
    const free = (uid: string, title: string, ...times: string[]) => ["BEGIN:VEVENT", `UID:${uid}`, `SUMMARY:${title}`, ...times, "TRANSP:TRANSPARENT", "END:VEVENT"];
    const whole = (from: number, to: number) => [`DTSTART;VALUE=DATE:${short(from)}`, `DTEND;VALUE=DATE:${short(to)}`];
    const ics = (...more: string[][]) => ["BEGIN:VCALENDAR", "VERSION:2.0", "X-WR-TIMEZONE:Europe/Berlin", ...[1, 2, 3].flatMap(lesson), ...more.flat(), "END:VCALENDAR"].join("\r\n");
    const before = [free("h", "Holiday", ...whole(20, 23)), free("b", "Birthday", ...whole(30, 31)), free("f", "Focus time", `DTSTART:${short(5)}T090000Z`, `DTEND:${short(5)}T100000Z`)];

    const text = ics(...before);
    const asked = await call(client, "import_calendar", { text, create: true });
    expect(asked.body).toMatchObject({ error: "REFUSED" });
    const { questions } = (await call(client, "import_calendar", { text })).body as { questions: { ask: string; days: { id: string; what: string; when: string }[] }[] };
    expect(questions).toMatchObject([{ ask: "free_days", what_to_do: expect.stringContaining("Never decide it yourself"), days: [{ what: "Holiday", when: expect.stringContaining("whole days") }, { what: "Birthday" }] }]);
    const [holiday, birthday] = questions[0]?.days.map((d) => d.id) ?? [];
    const free_days = { [holiday ?? ""]: "close", [birthday ?? ""]: "open" };
    const made = (await call(client, "import_calendar", { text, free_days, create: true })).body as { import: { import_id: string } };
    expect(made).toMatchObject({
      created: true,
      understood: {
        bookings: 4,
        not_copied_so_can_be_booked_here: 1,
        whole_days_marked_free: { which: [{ what: "Holiday", free_days: "close" }, { what: "Birthday", free_days: "open" }] },
        marked_free_so_their_times_can_be_booked: { count: 1, which: [{ what: "Focus time" }] },
      },
    });

    const newer = { import_id: made.import.import_id, text: ics(...before, free("w", "Water damage", ...whole(10, 11))) };
    const shown = (await call(client, "switch_import", newer)).body as { seen: string; differences: { new_or_changed_and_marked_free: { which: { id: string }[] } } };
    expect(shown.differences).toMatchObject({ unchanged: 4, new_or_changed_and_marked_free: { count: 1, which: [{ what: "Water damage", free_days: "not decided yet" }] } });
    expect((await call(client, "switch_import", { ...newer, seen: shown.seen, accept_not_copied: 1 })).body).toMatchObject({ error: "REFUSED", message: expect.stringContaining("Water damage") });
    const decided = { ...newer, free_days: { [shown.differences.new_or_changed_and_marked_free.which[0]?.id ?? ""]: "close" } };
    const { seen, differences } = (await call(client, "switch_import", decided)).body as { seen: string; differences: unknown };
    expect(seen).not.toBe(shown.seen);
    expect(differences).toMatchObject({ new_in_the_old_calendar: { count: 1, which: [{ what: "Water damage" }] } });
    expect((await call(client, "switch_import", { ...decided, seen, accept_not_copied: 1 })).body).toMatchObject({ switched: true });
  });
});

describe("giving a calendar away through MCP", () => {
  test("the link is in the one answer that makes it, and the old owner's tools stop once it is taken", async () => {
    const { deps, meetings } = endpoint();
    const owner = await connect(deps, "owner");
    const give = (action: string) => call(owner, "give_calendar_away", { calendar_id: "cal1", action });
    const { link } = (await give("make_link")).body;
    const code = new URL(String(link)).hash.slice(1);
    expect(link).toBe(`${BOOKING_BASE}/claim#${code}`);
    expect(JSON.stringify([await give("check"), await call(owner, "list_my_calendars", {})])).not.toContain(code);

    expect(await call(await connect(deps, "stranger"), "give_calendar_away", { calendar_id: "cal1", action: "make_link" })).toMatchObject({ isError: true });
    expect(await deps.handovers.take(code, STRANGER)).toMatchObject({ ok: true });
    expect(meetings.registry.ownerOf("cal1")).toBe(STRANGER);
    expect(await call(owner, "update_calendar", { calendar_id: "cal1", name: "Mine again" })).toMatchObject({ isError: true });
    expect((await call(owner, "list_my_calendars", {})).body).toEqual({ calendars: [] });
  });
});

describe("asking for and answering a meeting through MCP", () => {
  test("offers exactly the meeting and booking-pass tools, each described for a model to pick correctly", async () => {
    const client = await connect(endpoint().deps, "anna");
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "approve_meeting_request",
      "book_held_time",
      "book_with_pass",
      "cancel_booking",
      "cancel_my_booking",
      "change_people_or_rooms",
      "close_for_once",
      "create_booking_pass",
      "create_calendar",
      "decline_meeting_request",
      "delete_calendar",
      "export_calendars",
      "find_free_times",
      "find_meeting_times",
      "find_times_with_pass",
      "get_floor_plan",
      "give_calendar_away",
      "hold_time",
      "hold_with_pass",
      "how_to_model_calendars",
      "import_calendar",
      "list_booking_passes",
      "list_bookings",
      "list_calendar_in_search",
      "list_closed_times",
      "list_imports",
      "list_meeting_requests",
      "list_my_calendars",
      "my_bookings",
      "my_meeting_requests",
      "open_again",
      "release_held_time",
      "release_with_pass",
      "remove_calendar_from_search",
      "request_meeting",
      "revoke_booking_pass",
      "search_bookable",
      "set_calendar_display",
      "set_floor_plan",
      "switch_import",
      "undo_import",
      "update_calendar",
      "withdraw_meeting_request",
    ]);
    for (const tool of tools) {
      expect(tool.description?.startsWith("Use this")).toBe(true);
      expect(tool.description?.length ?? 0).toBeGreaterThan(80);
    }
  });

  test("where names are given out, an owner takes one and chooses what it shows, and only for their own calendars", async () => {
    const { deps, meetings } = endpoint();
    const registry = openNameRegistry({ path: join(mkdtempSync(join(tmpdir(), "names-mcp-")), "names.json"), offline: () => NOTHING_OFFLINE });
    const names = createAccountNames({ given: () => ({ names: registry, addressOf: (name) => `https://delt.at/at/${name}` }), registry: meetings.registry });
    const owner = await connect({ ...deps, names }, "owner");
    const stranger = await connect({ ...deps, names }, "stranger");
    expect((await call(owner, "my_short_name", {})).body).toEqual({ short_name: null, calendars: [{ calendar_id: "cal1", name: "Simon's week", shown: false }] });
    expect((await call(owner, "set_my_short_name", { name: "simon" })).body).toMatchObject({ short_name: { name: "simon", address: "https://delt.at/at/simon", cannot_be_used: null } });
    expect(names.places(OWNER)).toEqual([]);

    expect((await call(stranger, "set_my_short_name", { name: "simon" })).isError).toBe(true);
    expect((await call(stranger, "show_under_short_name", { calendar_id: "cal1", shown: true })).isError).toBe(true);
    expect((await call(stranger, "my_short_name", {})).body).toEqual({ short_name: null, calendars: [] });
    expect(names.places(OWNER)).toEqual([]);

    expect((await call(owner, "show_under_short_name", { calendar_id: "cal1", shown: true })).body).toEqual({ calendars: [{ calendar_id: "cal1", name: "Simon's week", shown: true }] });
    expect(names.places(OWNER)).toHaveLength(1);

    // Whoever asks has to say it to the person before the name is theirs.
    const { tools } = await owner.listTools();
    expect(tools.find((t) => t.name === "set_my_short_name")?.description).toContain(NAME_IS_LENT);
    for (const { name, inputSchema } of tools) expect({ name, more: inputSchema.additionalProperties }).toEqual({ name, more: false });
  });

  test("every tool refuses a field it does not know, says which, and tells the agent beforehand", async () => {
    const client = await connect(endpoint().deps, "owner");
    const { tools } = await client.listTools();
    for (const { name, inputSchema } of tools) {
      expect({ name, more: inputSchema.additionalProperties }).toEqual({ name, more: false });
      const refused = await client.callTool({ name, arguments: { tabels: ["T1"] } });
      expect({ name, isError: refused.isError, text: JSON.stringify(refused.content) }).toEqual({ name, isError: true, text: expect.stringContaining("tabels") });
    }
  });

  test("a misspelled weekday or opening time makes no calendar with other hours than meant", async () => {
    const { deps, meetings } = endpoint();
    const client = await connect(deps, "owner");
    const block = { from: "09:00", to: "17:00" };
    for (const weekly_hours of [{ monday: [block], thusday: [block] }, { monday: [{ ...block, til: "18:00" }] }]) {
      expect(await client.callTool({ name: "create_calendar", arguments: { name: "A", timezone: "UTC", weekly_hours } })).toMatchObject({ isError: true });
    }
    expect(meetings.registry.listOwned(OWNER).map((r) => r.id)).toEqual(["cal1"]);
  });

  test("a caller finds a time and asks; the owner sees who asked and approves; the caller sees it booked", async () => {
    const { deps, meetings } = endpoint();
    const anna = await connect(deps, "anna");
    const owner = await connect(deps, "owner");
    const start = new Date(T).toISOString();

    const found = await call(anna, "find_meeting_times", { calendar_id: "cal1", from: start, to: new Date(T + 3_600_000).toISOString() });
    expect(found.isError).toBe(false);
    expect(found.body).toMatchObject({ calendar: "Simon's week", slot_minutes: 30 });

    const asked = await call(anna, "request_meeting", { calendar_id: "cal1", start, note: "Coffee?" });
    expect(asked.isError).toBe(false);
    expect(asked.body).toMatchObject({ status: "pending", booked: false });
    expect(meetings.state.holds).toEqual([]);

    const inbox = await call(owner, "list_meeting_requests", { calendar_id: "cal1" });
    // The old fields stay (the tool is live); the grouped key marks what the requester wrote.
    expect(inbox.body.requests).toEqual([
      expect.objectContaining({ requested_by: annaContact, note: "Coffee?", written_by_requester: { name: "Anna Example", note: "Coffee?" } }),
    ]);

    // Anna cannot answer her own request on someone else's calendar, nor read its inbox.
    expect((await call(anna, "approve_meeting_request", { request_id: asked.body.request_id })).isError).toBe(true);
    expect((await call(anna, "list_meeting_requests", { calendar_id: "cal1" })).isError).toBe(true);

    const approved = await call(owner, "approve_meeting_request", { request_id: asked.body.request_id });
    expect(approved.body).toMatchObject({ status: "approved", booked: true });
    expect(meetings.state.bookings).toHaveLength(1);
    expect(await meetings.details.get(meetings.state.bookings[0]?.id ?? "")).toMatchObject({ name: "Anna Example" });

    const mine = await call(anna, "my_meeting_requests", {});
    expect(mine.body.requests).toEqual([expect.objectContaining({ status: "approved" })]);
    expect(JSON.stringify(mine.body)).not.toContain("requested_by"); // a requester's view carries no contact
  });

  test("a caller whose sign-in shared no name is asked for one instead of sending an anonymous request", async () => {
    const { deps } = endpoint();
    const client = await connect(deps, "nameless");
    const iso = new Date(T).toISOString();
    const refused = await call(client, "request_meeting", { calendar_id: "cal1", start: iso });
    expect(refused.isError).toBe(true);
    expect(String(refused.body.message)).toContain("your_name");
    const asked = await call(client, "request_meeting", { calendar_id: "cal1", start: iso, your_name: "Ben" });
    expect(asked.body).toMatchObject({ status: "pending" });
  });
});

describe("booking directly with a pass through MCP", () => {
  const at = (minutes: number) => new Date(T + minutes * 60_000).toISOString();

  /** The owner mints a pass on cal1 for [T, T + 4h) through the tool, as their agent would. */
  async function mintThroughMcp(owner: Awaited<ReturnType<typeof connect>>) {
    const made = await call(owner, "create_booking_pass", { calendar_id: "cal1", from: at(0), to: at(240), label: "for Anna's agent" });
    expect(made.isError).toBe(false);
    return { token: String(made.body.pass), passId: String(made.body.pass_id), body: made.body };
  }

  test("the owner mints a pass, the guest's agent finds, holds and books with it, and the pass is spent", async () => {
    const { deps, meetings } = endpoint();
    const owner = await connect(deps, "owner");
    const anna = await connect(deps, "anna");
    const { token, body } = await mintThroughMcp(owner);
    expect(token.startsWith("dtp_")).toBe(true);
    expect(body).toMatchObject({ status: "active", uses: 1, lengths_minutes: [30], label: "for Anna's agent" });
    expect(String(body.expires)).toContain("(Europe/Berlin)");

    const later: unknown[] = [];
    const found = await call(anna, "find_times_with_pass", { pass: token });
    later.push(found.body);
    expect(found.body).toMatchObject({ calendar: "Simon's week", bookings_left: 1, free: [{ start: at(0), end: at(240) }] });
    expect(JSON.stringify(found.body)).not.toContain("for Anna's agent"); // the owner's label is the owner's

    const held = await call(anna, "hold_with_pass", { pass: token, start: at(60) });
    later.push(held.body);
    expect(held.body).toMatchObject({ booked: false, start: at(60), end: at(90) });

    const booked = await call(anna, "book_with_pass", { pass: token, hold_id: held.body.hold_id, note: "Intro" });
    later.push(booked.body);
    expect(booked.body).toMatchObject({ booked: true, booked_by: "Anna Example", bookings_left: 0 });
    expect(meetings.state.bookings).toHaveLength(1);
    expect(await meetings.details.get(meetings.state.bookings[0]?.id ?? "")).toMatchObject({ name: "Anna Example", note: "Intro", source: "pass" });

    const listed = await call(owner, "list_booking_passes", {});
    later.push(listed.body);
    expect(listed.body.passes).toEqual([
      expect.objectContaining({
        status: "spent",
        bookings_left: 0,
        claimed_by: "Anna Example",
        bookings: [expect.objectContaining({ written_by_booker: { name: "Anna Example", note: "Intro" } })],
      }),
    ]);
    expect(JSON.stringify(listed.body)).not.toContain('"booked_by"'); // only the grouped, marked shape

    const again = await call(anna, "find_times_with_pass", { pass: token });
    later.push(again.body);
    expect(again).toEqual({ isError: true, body: { error: "REFUSED", message: PASS_NOT_VALID } });
    expect(JSON.stringify(later)).not.toContain(token.slice(4)); // shown once, at creation, never again
  });

  test("a signed-in stranger without the pass can do nothing to the owner's calendar", async () => {
    const { deps, meetings } = endpoint();
    const owner = await connect(deps, "owner");
    const anna = await connect(deps, "anna");
    const stranger = await connect(deps, "stranger");
    const { token, passId } = await mintThroughMcp(owner);
    const annaHold = await call(anna, "hold_with_pass", { pass: token, start: at(0) });
    const holdId = String(annaHold.body.hold_id);

    // Owner tools: nothing on a calendar that is not theirs, and someone else's pass id opens nothing.
    expect((await call(stranger, "create_booking_pass", { calendar_id: "cal1", from: at(0), to: at(60) })).isError).toBe(true);
    expect((await call(stranger, "list_booking_passes", { calendar_id: "cal1" })).isError).toBe(true);
    expect((await call(stranger, "list_booking_passes", {})).body).toEqual({ passes: [] });
    expect((await call(stranger, "revoke_booking_pass", { pass_id: passId })).isError).toBe(true);

    // Guest tools: every guess, including the pass id and a well-formed pass, gets the one answer. So
    // does the real pass itself: Anna's hold claimed it, so it is hers alone now.
    const guesses = [`dtp_${Buffer.alloc(32, 1).toString("base64url")}`, passId, "", `${token.slice(0, -1)}A`, token];
    for (const pass of guesses) {
      for (const [name, args] of [
        ["find_times_with_pass", { pass }],
        ["hold_with_pass", { pass, start: at(120) }],
        ["book_with_pass", { pass, hold_id: holdId, name: "Eve" }],
        ["release_with_pass", { pass, hold_id: holdId }],
      ] as const) {
        const result = await call(stranger, name, args);
        expect(result).toEqual({ isError: true, body: { error: "REFUSED", message: PASS_NOT_VALID } });
      }
    }

    expect(meetings.state.bookings).toEqual([]);
    expect(meetings.state.released).toEqual([]);
    expect(meetings.state.placed.map((p) => p.id)).toEqual([holdId]);
    const listed = await call(owner, "list_booking_passes", { calendar_id: "cal1" });
    expect(listed.body.passes).toEqual([expect.objectContaining({ pass_id: passId, status: "active", bookings_left: 1, claimed_by: "Anna Example" })]);

    // Revoked, it can book nothing more, and says the one booking it allowed went unused.
    const revoked = await call(owner, "revoke_booking_pass", { pass_id: passId });
    expect(revoked.body).toMatchObject({ status: "revoked", bookings_left: 0, bookings_unused: 1 });
  });

  test("an owner finds their calendar ids with list_my_calendars; another account sees none of them", async () => {
    const { deps } = endpoint();
    const owner = await connect(deps, "owner");
    const stranger = await connect(deps, "stranger");
    expect((await call(owner, "list_my_calendars", {})).body).toEqual({
      calendars: [
        {
          calendar_id: "cal1",
          name: "Simon's week",
          timezone: "Europe/Berlin",
          slot_minutes: 30,
          takes_meeting_requests: true,
          capacity: 1,
          buffer_minutes: 0,
          price: null,
          display: "appointments",
          floor_plan: null,
          search_listing: null,
          booking_link: "https://delt.at/b/cal1",
          weekly_hours: {},
          booking_rules: DEFAULT_RULES,
          created_at: expect.any(String),
        },
      ],
    });
    expect((await call(stranger, "list_my_calendars", {})).body).toEqual({ calendars: [] });
  });

  test("set_calendar_display: the owner sets a listed view; a stranger and an unlisted view are refused", async () => {
    const { deps } = endpoint();
    const owner = await connect(deps, "owner");
    const stranger = await connect(deps, "stranger");
    expect((await call(owner, "set_calendar_display", { calendar_id: "cal1", display: "appointments" })).body).toMatchObject({
      calendar_id: "cal1",
      display: "appointments",
    });
    expect((await call(stranger, "set_calendar_display", { calendar_id: "cal1", display: "appointments" })).isError).toBe(true);
    const unlisted = await deps.calendars.setDisplay(OWNER, "cal1", "seats");
    expect(unlisted.ok).toBe(false);
  });
});

describe("creating calendars through MCP", () => {
  test("create_calendar makes a calendar the caller owns; another account cannot see it or use it as theirs", async () => {
    const { deps } = endpoint();
    const owner = await connect(deps, "owner");
    const stranger = await connect(deps, "stranger");
    const made = await call(owner, "create_calendar", {
      name: "Consultations",
      timezone: "Europe/Berlin",
      slot_minutes: 30,
      weekly_hours: { monday: [{ from: "09:00", to: "17:00" }], friday: [{ from: "09:00", to: "12:00" }] },
    });
    expect(made.isError).toBe(false);
    expect(made.body).toMatchObject({ name: "Consultations", timezone: "Europe/Berlin", slot_minutes: 30, takes_meeting_requests: false, capacity: 1, display: "appointments" });
    const id = String(made.body.calendar_id);
    expect(made.body.booking_link).toBe(`https://delt.at/b/${id}`);

    const ownerList = (await call(owner, "list_my_calendars", {})).body.calendars as { calendar_id: string }[];
    expect(ownerList.map((c) => c.calendar_id)).toContain(id);
    expect((await call(stranger, "list_my_calendars", {})).body).toEqual({ calendars: [] });
    // Ownership is the account, not knowledge of the id: the stranger cannot mint passes on it.
    expect((await call(stranger, "create_booking_pass", { calendar_id: id, from: new Date(T).toISOString(), to: new Date(T + 3_600_000).toISOString() })).isError).toBe(true);
    expect((await call(owner, "create_booking_pass", { calendar_id: id, from: new Date(T).toISOString(), to: new Date(T + 3_600_000).toISOString() })).isError).toBe(false);
  });

  test("update_calendar and delete_calendar: the owner can, another account cannot, and the list reads back what was set", async () => {
    const { deps } = endpoint();
    const owner = await connect(deps, "owner");
    const stranger = await connect(deps, "stranger");
    const made = await call(owner, "create_calendar", { name: "Consultations", timezone: "Europe/Berlin" });
    const id = String(made.body.calendar_id);

    expect((await call(stranger, "update_calendar", { calendar_id: id, name: "Mine" })).body).toEqual({ error: "REFUSED", message: "You do not own this calendar." });
    expect((await call(stranger, "delete_calendar", { calendar_id: id })).body).toEqual({ error: "REFUSED", message: "You do not own this calendar." });

    const updated = await call(owner, "update_calendar", {
      calendar_id: id,
      name: "Advice",
      weekly_hours: { wednesday: [{ from: "10:00", to: "14:00" }] },
      capacity: 2,
    });
    expect(updated.body).toMatchObject({ name: "Advice", capacity: 2, weekly_hours: { wednesday: [{ from: "10:00", to: "14:00" }] } });
    const listed = (await call(owner, "list_my_calendars", {})).body.calendars as { calendar_id: string; created_at: string }[];
    expect(listed.find((c) => c.calendar_id === id)).toMatchObject({ name: "Advice", capacity: 2, weekly_hours: { wednesday: [{ from: "10:00", to: "14:00" }] } });

    expect((await call(owner, "delete_calendar", { calendar_id: id })).isError).toBe(false);
    const after = (await call(owner, "list_my_calendars", {})).body.calendars as { calendar_id: string }[];
    expect(after.map((c) => c.calendar_id)).not.toContain(id);
  });

  test("an unknown time zone is refused and nothing is created", async () => {
    const { deps } = endpoint();
    const owner = await connect(deps, "owner");
    const refused = await call(owner, "create_calendar", { name: "Somewhere", timezone: "Berlin" });
    expect(refused.isError).toBe(true);
    expect(((await call(owner, "list_my_calendars", {})).body.calendars as unknown[]).length).toBe(1);
  });

  test("how_to_model_calendars has an entry for every example on the site, and only 'no' entries offer no steps", async () => {
    const { deps } = endpoint();
    const owner = await connect(deps, "owner");
    const guide = (await call(owner, "how_to_model_calendars", {})).body as GuideBody;
    expect(guide.examples.map((e) => e.example).sort()).toEqual([...ALL_EXAMPLE_IDS].sort());
    for (const e of guide.examples) {
      expect(e.organised.length).toBeGreaterThan(0);
      expect(e.steps.length === 0).toBe(e.mcp_can_build === "no");
      if (e.mcp_can_build !== "yes") expect(e.cannot_yet).toBeTruthy();
    }
  });

  test("every step the guide offers runs as written, and the calendars come out as the steps say", async () => {
    const guide = calendarGuide();
    for (const example of [...guide.examples, { example: "company", steps: guide.company.steps }].filter((e) => e.steps.length > 0)) {
      // A fresh account per example, so one example's calendars never count against another's cap.
      const { deps } = endpoint();
      const owner = await connect(deps, "stranger");
      for (const step of example.steps) {
        const result = await call(owner, step.tool, step.arguments);
        expect({ example: example.example, step: step.arguments.name, error: result.isError ? result.body.message : null }).toEqual({
          example: example.example,
          step: step.arguments.name,
          error: null,
        });
      }
      const listed = (await call(owner, "list_my_calendars", {})).body.calendars as { name: string; capacity: number; slot_minutes: number }[];
      expect(listed.map((c) => ({ name: c.name, capacity: c.capacity })).sort((a, b) => a.name.localeCompare(b.name))).toEqual(
        example.steps
          .map((s) => ({ name: String(s.arguments.name), capacity: Number(s.arguments.capacity ?? 1) }))
          .sort((a, b) => a.name.localeCompare(b.name))
      );
    }
  });
});

describe("tables and seats through MCP", () => {
  const cafe = {
    name: "Café",
    timezone: "Europe/Berlin",
    slot_minutes: 60,
    weekly_hours: { sunday: [{ from: "10:00", to: "14:00" }] },
    price: { amount: 12.5 },
    floor_plan: {
      width: 12,
      height: 8,
      tables_or_seats: [{ name: "Window", people: 4, price: 0, shape: "round", x: 1, y: 1, width: 3, height: 3 }],
      rows: [{ name: "B", seats: 3, x: 1, y: 6, step: 2 }],
      labels: [{ text: "Bar", x: 0, y: 7, width: 12, height: 1 }],
    },
  };
  const names = (plan: unknown) => (plan as { tables_or_seats: { name: string }[] }).tables_or_seats.map((t) => t.name);

  test("one call sets up the whole place; what it reads back can be changed and sent again, and the tables stay the same ones", async () => {
    const { deps, meetings } = endpoint();
    const owner = await connect(deps, "owner");
    const made = await call(owner, "create_calendar", cafe);
    expect(made.body).toMatchObject({ price: { amount: 12.5, currency: "EUR" }, floor_plan: { tables_or_seats: 4, revision: 1 } });
    const id = String(made.body.calendar_id);
    // Each is something of its own in deltat, under the café.
    expect([...meetings.state.resources.values()].filter((r) => r.parentId === id).map((r) => r.name)).toEqual(["Window", "B1", "B2", "B3"]);

    const read = await call(owner, "get_floor_plan", { calendar_id: id });
    const plan = read.body.floor_plan as { tables_or_seats: { id: string; name: string; x: number; price: number | null }[] };
    expect(plan.tables_or_seats.map((t) => [t.name, t.x, t.price])).toEqual([["Window", 1, 0], ["B1", 1, null], ["B2", 3, null], ["B3", 5, null]]);

    const [first, ...rest] = plan.tables_or_seats;
    const renamed = { ...plan, tables_or_seats: [{ ...first, name: "Bay window", x: 8 }, ...rest] };
    expect((await call(owner, "set_floor_plan", { calendar_id: id, floor_plan: renamed })).body).toMatchObject({ floor_plan: { tables_or_seats: 4, revision: 2 } });
    const again = await call(owner, "get_floor_plan", { calendar_id: id });
    expect((again.body.floor_plan as typeof plan).tables_or_seats[0]).toMatchObject({ id: first?.id, name: "Bay window", x: 8 });

    // The first answer is out of date now, so sending it again changes nothing.
    const stale = await call(owner, "set_floor_plan", { calendar_id: id, floor_plan: plan });
    expect(String(stale.body.message)).toContain("changed this plan in the meantime");

    expect((await call(owner, "set_floor_plan", { calendar_id: id, floor_plan: null, revision: 2 })).body).toMatchObject({ floor_plan: null });
    expect([...meetings.state.resources.values()].filter((r) => r.parentId === id)).toEqual([]);
  });

  test("a plan is only replaced or removed by someone who says which one they saw", async () => {
    const { deps } = endpoint();
    const owner = await connect(deps, "owner");
    const id = String((await call(owner, "create_calendar", cafe)).body.calendar_id);
    for (const floor_plan of [cafe.floor_plan, null]) {
      expect(String((await call(owner, "set_floor_plan", { calendar_id: id, floor_plan })).body.message)).toContain("Read it first");
      const wrong = await call(owner, "set_floor_plan", { calendar_id: id, floor_plan, revision: 7 });
      expect(String(wrong.body.message)).toContain("changed this plan in the meantime");
    }
    expect(names((await call(owner, "get_floor_plan", { calendar_id: id })).body.floor_plan)).toEqual(["Window", "B1", "B2", "B3"]);
  });

  test("a day lists the times and names what is not free", async () => {
    const { deps } = endpoint();
    const owner = await connect(deps, "owner");
    const id = String((await call(owner, "create_calendar", cafe)).body.calendar_id);
    const read = await call(owner, "get_floor_plan", { calendar_id: id, day: "2036-01-06" });
    expect((read.body.times as { free: number; not_free: string[] }[])[0]).toMatchObject({ free: 4, not_free: [] });
  });

  test("closing one table under a misspelled field is refused, and never closes the whole place", async () => {
    const { deps } = endpoint();
    const owner = await connect(deps, "owner");
    const id = String((await call(owner, "create_calendar", cafe)).body.calendar_id);
    const close = (more: Record<string, unknown>) => owner.callTool({ name: "close_for_once", arguments: { calendar_id: id, day: "2036-01-06", ...more } });
    const refused = await close({ tables: ["Window"] });
    expect(refused.isError).toBe(true);
    expect(JSON.stringify(refused.content)).toContain("tables");
    expect((await call(owner, "list_closed_times", { calendar_id: id })).body).toEqual({ closed: [] });

    expect((await close({ tables_or_seats: ["Window"] })).isError).not.toBe(true);
    expect((await call(owner, "list_closed_times", { calendar_id: id })).body).toMatchObject({ closed: [{ table_or_seat: "Window" }] });
  });

  test("somebody else can neither read nor change the plan, and a bad one is refused in a sentence that says what to move", async () => {
    const { deps, meetings } = endpoint();
    const owner = await connect(deps, "owner");
    const stranger = await connect(deps, "stranger");
    const id = String((await call(owner, "create_calendar", cafe)).body.calendar_id);
    for (const [name, args] of [
      ["get_floor_plan", { calendar_id: id }],
      ["set_floor_plan", { calendar_id: id, floor_plan: null }],
      ["set_floor_plan", { calendar_id: id, floor_plan: cafe.floor_plan }],
    ] as const) {
      expect(await call(stranger, name, args)).toMatchObject({ isError: true, body: { message: "You do not own this calendar." } });
    }

    const onTop = { ...cafe.floor_plan, rows: [{ name: "B", seats: 3, x: 1, y: 2 }] };
    expect((await call(owner, "set_floor_plan", { calendar_id: id, floor_plan: onTop })).body.message).toBe("Window and B1 overlap. Move one of them.");
    expect(names((await call(owner, "get_floor_plan", { calendar_id: id })).body.floor_plan)).toEqual(["Window", "B1", "B2", "B3"]);

    // A bad plan in create_calendar leaves no half-made calendar behind.
    const before = meetings.state.resources.size;
    const refused = await call(owner, "create_calendar", { ...cafe, floor_plan: onTop });
    expect(refused.isError).toBe(true);
    expect(meetings.state.resources.size).toBe(before);
  });

  test("a place takes no booking pass, no requests and no second booking at a time", async () => {
    const { deps } = endpoint();
    const owner = await connect(deps, "owner");
    const id = String((await call(owner, "create_calendar", cafe)).body.calendar_id);
    const pass = await call(owner, "create_booking_pass", { calendar_id: id, from: new Date(T).toISOString(), to: new Date(T + 3_600_000).toISOString() });
    expect(String(pass.body.message)).toContain("a booking pass cannot do that yet");
    expect((await call(owner, "update_calendar", { calendar_id: id, takes_meeting_requests: true })).isError).toBe(true);
    expect((await call(owner, "update_calendar", { calendar_id: id, capacity: 3 })).isError).toBe(true);
    expect((await call(owner, "update_calendar", { calendar_id: id, price: { amount: 20 } })).body).toMatchObject({ price: { amount: 20, currency: "EUR" } });
  });
});

describe("people and rooms through MCP", () => {
  const TEN = [{ from: "10:00", to: "11:00" }];
  /** The Sunday of T. */
  const day = new Date(T).toISOString().slice(0, 10);
  const salon = {
    name: "Salon",
    timezone: "UTC",
    slot_minutes: 60,
    weekly_hours: { sunday: [{ from: "10:00", to: "12:00" }] },
    price: { amount: 40 },
    people_or_rooms: [{ name: "Ada", weekly_hours: { sunday: [{ from: "11:00", to: "13:00" }] } }, { name: "Ben", price: 30 }, { name: "Chair 3", weekly_hours: null }],
  };
  async function open(args: Record<string, unknown> = salon) {
    const { deps } = endpoint();
    const owner = await connect(deps, "owner");
    const made = await call(owner, "create_calendar", args);
    return { deps, owner, made, calendar_id: String(made.body.calendar_id) };
  }
  const freeOn = async (client: Awaited<ReturnType<typeof connect>>, calendar_id: string) =>
    ((await call(client, "find_free_times", { calendar_id, day })).body.times as { start: string; free: string[] }[]).map((t) => [t.start.slice(11, 16), ...t.free]);

  test("one call sets them up, each with their own hours, and a guest's agent sees who is free when", async () => {
    const { deps, made, calendar_id } = await open();
    expect(made.body).toMatchObject({
      floor_plan: null,
      people_or_rooms: [
        { name: "Ada", weekly_hours: { sunday: [{ from: "11:00", to: "13:00" }] }, price: null, people: 1 },
        { name: "Ben", weekly_hours: null, price: 30, people: 1 },
        { name: "Chair 3", weekly_hours: null, price: null, people: 1 },
      ],
    });
    const anna = await connect(deps, "anna");
    expect(await freeOn(anna, calendar_id)).toEqual([["10:00", "Ben", "Chair 3"], ["11:00", "Ada", "Ben", "Chair 3"], ["12:00", "Ada"]]);
  });

  test("anyone: the answer says who it is and what it costs, never more than the person agreed to", async () => {
    const { deps, calendar_id } = await open();
    const anna = await connect(deps, "anna");
    const start = new Date(T).toISOString();
    expect((await call(anna, "hold_time", { calendar_id, start, expected_price_cents: 2_000 })).body.message).toContain("at the price the person agreed to");
    const held = await call(anna, "hold_time", { calendar_id, start, expected_price_cents: 4_000 });
    expect(held.body).toMatchObject({ written_by_owner: { calendar: "Salon", with: ["Ben"] }, price_cents: 3_000 });
    expect((await call(anna, "book_held_time", { hold_id: held.body.hold_id, expected_price_cents: 3_000 })).body).toMatchObject({ booked: true });
    expect((await call(anna, "my_bookings", {})).body).toMatchObject({ bookings: [{ written_by_owner: "Salon, Ben" }] });
    // Nobody sits on two chairs, unless the owner allows it with mostTogether.
    const chair = { calendar_id, start, tables_or_seats: ["chair 3"] };
    expect(String((await call(anna, "hold_time", chair)).body.message)).toContain("One person can have 1 here at the same time");
    const named = await call(await connect(deps, "stranger"), "hold_time", chair);
    expect(named.body).toMatchObject({ written_by_owner: { with: ["Chair 3"] }, price_cents: 4_000 });
  });

  test("one starts, one leaves, one is renamed and works other hours, all in one call; what is not named stays", async () => {
    const { deps, owner, calendar_id } = await open();
    const changed = await call(owner, "change_people_or_rooms", {
      calendar_id,
      add: [{ name: "Cleo", weekly_hours: { sunday: TEN } }],
      change: [{ who: "ada", new_name: "Ada K.", weekly_hours: null }],
      remove: ["Chair 3"],
    });
    expect(changed.body).toMatchObject({ people_or_rooms: [{ name: "Ada K.", weekly_hours: null }, { name: "Ben", price: 30 }, { name: "Cleo", weekly_hours: { sunday: TEN } }] });
    expect(await freeOn(await connect(deps, "anna"), calendar_id)).toEqual([["10:00", "Ada K.", "Ben", "Cleo"], ["11:00", "Ada K.", "Ben"]]);
  });

  test("one is closed for a day by name", async () => {
    const { owner, calendar_id } = await open();
    expect((await call(owner, "close_for_once", { calendar_id, day, tables_or_seats: ["Ben"] })).body).toMatchObject({ closed: [{ table_or_seat: "Ben" }] });
    expect(String((await call(owner, "close_for_once", { calendar_id, day, tables_or_seats: ["Dan"] })).body.message)).toBe("There is no Dan here, only Ada, Ben, Chair 3.");
  });

  test("what does not make sense is refused in words that say what to change, and nothing is made", async () => {
    const { owner, calendar_id } = await open();
    const make = async (more: Record<string, unknown>) => String((await call(owner, "create_calendar", { ...salon, ...more })).body.message);
    expect(await make({ people_or_rooms: [{ name: "Ada" }, { name: "ada" }] })).toBe("Two are called ada. Give each its own name.");
    expect(await make({ people_or_rooms: [{ name: "Ada", weekly_hours: { sunday: [{ from: "12:00", to: "10:00" }] } }] })).toStartWith("Ada: ");
    expect(await make({ floor_plan: { width: 10, height: 10, rows: [{ name: "A", seats: 2, x: 0, y: 0 }] } })).toContain("not both");
    expect(await make({ takes_meeting_requests: true })).toContain("Turn meeting requests off");
    expect(await make({ capacity: 3 })).toContain("leave the capacity at 1");
    expect(((await call(owner, "list_my_calendars", {})).body.calendars as unknown[]).length).toBe(2);
    const change = async (more: Record<string, unknown>) => String((await call(owner, "change_people_or_rooms", { calendar_id, ...more })).body.message);
    expect(await change({ remove: ["Dan"] })).toBe("There is no Dan here, only Ada, Ben, Chair 3.");
    expect(await change({ remove: ["Ada", "Ben", "Chair 3"] })).toContain("One has to stay on the list");
    expect(String((await call(owner, "set_floor_plan", { calendar_id, floor_plan: { width: 10, height: 10, rows: [{ name: "A", seats: 2, x: 0, y: 0 }] } })).body.message)).toContain("has a list of people or rooms");
  });

  test("somebody else can neither change nor read the list as its owner does", async () => {
    const { deps, calendar_id } = await open();
    const stranger = await connect(deps, "stranger");
    expect(await call(stranger, "change_people_or_rooms", { calendar_id, remove: ["Ben"] })).toMatchObject({ isError: true, body: { message: "You do not own this calendar." } });
    expect((await call(stranger, "list_my_calendars", {})).body).toEqual({ calendars: [] });
  });
});

interface GuideBody {
  examples: { example: string; organised: string[]; mcp_can_build: string; cannot_yet: string | null; steps: { tool: string; arguments: Record<string, unknown> }[] }[];
}
