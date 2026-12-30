// Something to look at on the dashboard: a Δt and a site of their own on this computer, filled with
// calendars, and guests who search, open pages, hold and book. Everything is thrown away at the end.
//   DELTAT_BIN=/path/to/deltat bun run observe:load [seconds] [guests at once] [--keep]
// Needs `bun run build` in demo first. --keep leaves the site running afterwards, until Ctrl-C.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { restaurantPlan, screenPlan } from "@open-deltat/examples/lib/example-plans";

const [SITE_PORT, DELTAT_PORT, METRICS_PORT, SIGN_IN_PORT] = [3071, 5671, 5672, 5673];
const SITE = `http://localhost:${SITE_PORT}`;
const ISSUER = `http://localhost:${SIGN_IN_PORT}`;
const PASSWORD = "local-observe"; // guards nothing: this Δt listens on this computer and is gone afterwards
const numbers = process.argv.slice(2).map(Number).filter(Number.isFinite);
const [seconds = 60, together = 8] = numbers;

// A pretend sign-in, so that guests can hold and book: whoever is named in the token is signed in.
const keys = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
const publicKey = { ...(await crypto.subtle.exportKey("jwk", keys.publicKey)), kid: "local", alg: "RS256", use: "sig" };
const b64 = (part: string | ArrayBuffer) => Buffer.from(part as string).toString("base64url");
async function tokenFor(sub: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const body = `${b64(JSON.stringify({ alg: "RS256", kid: "local" }))}.${b64(JSON.stringify({ iss: ISSUER, aud: "local", sub, iat: now, exp: now + 86_400 }))}`;
  return `${body}.${b64(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", keys.privateKey, new TextEncoder().encode(body)))}`;
}
const signIn = Bun.serve({
  port: SIGN_IN_PORT,
  hostname: "localhost",
  fetch(req) {
    if (new URL(req.url).pathname === "/oauth2/jwks") return Response.json({ keys: [publicKey] });
    const claims = req.headers.get("authorization")?.split(".")[1];
    const { sub } = claims ? (JSON.parse(Buffer.from(claims, "base64url").toString()) as { sub: string }) : { sub: "nobody" };
    return Response.json({ sub, name: sub, email: `${sub}@example.com`, email_verified: true });
  },
});

// Asked for and not guessed: whatever old Δt is installed would be measured without a word.
const binary = process.env.DELTAT_BIN;
if (!binary) throw new Error("Say which Δt to measure: DELTAT_BIN=/path/to/deltat bun run observe:load");
const data = mkdtempSync(join(tmpdir(), "tap-observe-"));
const deltat = Bun.spawn([binary], {
  env: { DELTAT_BIND: "127.0.0.1", DELTAT_PORT: String(DELTAT_PORT), DELTAT_METRICS_PORT: String(METRICS_PORT), DELTAT_DATA_DIR: join(data, "deltat"), DELTAT_PASSWORD: PASSWORD },
  stdout: Bun.file(join(data, "deltat.log")),
});
const files = ["ACCOUNTS", "PUBLIC_BOOKABLES", "BOOKING_DETAILS", "BOOKING_PASSES", "CANCELLING", "GUEST_MAIL", "IDENTITY_LINKS", "LISTING_KEY", "MEETING_REQUESTS", "OPEN_HOLDS", "PURCHASES", "SAVED_CARDS", "SELLER_ACCOUNTS"];
const site = Bun.spawn([process.execPath, "run", "server.ts"], {
  cwd: join(import.meta.dir, ".."),
  stdout: Bun.file(join(data, "site.log")),
  stderr: "inherit",
  env: {
    PATH: process.env.PATH,
    NODE_ENV: "production",
    OTEL_EXPORTER_OTLP_ENDPOINT: process.env.OTEL_EXPORTER_OTLP_ENDPOINT ?? "http://localhost:4318",
    PORT: String(SITE_PORT),
    PUBLIC_BASE_URL: SITE,
    DELTAT_HOST: "127.0.0.1",
    DELTAT_PORT: String(DELTAT_PORT),
    DELTAT_PASSWORD: PASSWORD,
    AUTH_ISSUER: ISSUER,
    AUTH_CLIENT_ID: "local",
    ...Object.fromEntries(files.map((name) => [`${name}_PATH`, join(data, `${name}.json`)])),
  },
});
function stop(): void {
  site.kill();
  deltat.kill();
  void signIn.stop(true);
  rmSync(data, { recursive: true, force: true });
}
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    stop();
    process.exit(130);
  });
}

const took = new Map<string, number[]>();
async function timed<T>(what: string, run: () => Promise<T>): Promise<T> {
  const began = performance.now();
  const result = await run();
  took.set(what, [...(took.get(what) ?? []), performance.now() - began]);
  return result;
}
const page = (what: string, path: string, address: string) =>
  timed(`page ${what}`, async () => {
    const res = await fetch(SITE + path, { headers: { "x-forwarded-for": address } });
    await res.text();
    if (!res.ok) throw new Error(`${path} answered ${res.status}`);
  });

type Answer = Record<string, unknown> & { error?: string };
async function call(token: string, name: string, args: Record<string, unknown>): Promise<Answer> {
  return timed(`tool ${name}`, async () => {
    const res = await fetch(`${SITE}/mcp`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    });
    const reply = (await res.json()) as { result?: { content: { text: string }[] } };
    const text = reply.result?.content[0]?.text;
    if (!text) throw new Error(`${name} answered ${res.status} without a result`);
    return JSON.parse(text) as Answer;
  });
}

const DAY = 86_400_000;
const pick = <T>(of: readonly T[]): T | undefined => of[Math.floor(Math.random() * of.length)];
const everyDay = Object.fromEntries(["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"].map((d) => [d, [{ from: "08:00", to: "22:00" }]]));

async function setUp(owner: string): Promise<string[]> {
  const make = async (name: string, kind: string, more: Record<string, unknown>) => {
    const made = await call(owner, "create_calendar", { name, timezone: "Europe/Berlin", weekly_hours: everyDay, ...more });
    if (made.error) throw new Error(`${name}: ${JSON.stringify(made)}`);
    await call(owner, "list_calendar_in_search", { calendar_id: made.calendar_id, kind, place: "Cologne", latitude: 50.94, longitude: 6.96 });
    return String(made.calendar_id);
  };
  const places = [
    await make("Restaurant", "food/restaurant-table", { slot_minutes: 120, floor_plan: restaurantPlan() }),
    await make("Cinema", "culture/cinema-seat", { slot_minutes: 120, floor_plan: screenPlan() }),
  ];
  const courts: string[] = [];
  // With the two places, as many as one account may have.
  for (const n of Array.from({ length: 18 }, (_, i) => i + 1)) courts.push(await make(`Court ${n}`, "sport/tennis-court", { slot_minutes: 60 }));
  return [...places, ...courts];
}

async function guest(calendars: readonly string[], n: number): Promise<void> {
  const token = await tokenFor(`guest-${n}`);
  const calendar = pick(calendars.slice(0, 2).concat(pick(calendars.slice(2)) ?? [])) ?? "";
  const day = new Date(Date.now() + (1 + Math.floor(Math.random() * 14)) * DAY).toISOString().slice(0, 10);
  // Each guest has an address of their own. From a single one the site answers only 240 searches an hour
  // (calendar-search-live.ts), and refusing the rest is so quick that search would look fast.
  const address = `10.0.${n >> 8}.${n & 255}`;
  await page("/", "/", address);
  await page("/search", "/search?near=Cologne&when=week", address);
  await page("/b/[id]", `/b/${calendar}`, address);
  await page("/demos/restaurant", "/demos/restaurant", address);
  await call(token, "search_bookable", { latitude: 50.94, longitude: 6.96, day, days: 1 });
  const free = await call(token, "find_free_times", { calendar_id: calendar, day });
  const time = pick((free.times ?? []) as { start: string; free?: string[] }[]);
  if (!time) return;
  const seat = time.free && pick(time.free);
  const held = await call(token, "hold_time", { calendar_id: calendar, start: time.start, ...(seat && { tables_or_seats: [seat] }) });
  if (!held.hold_id) return; // somebody else was faster, which is part of the picture
  await call(token, n % 5 === 0 ? "release_held_time" : "book_held_time", { hold_id: held.hold_id, ...(n % 5 !== 0 && { expected_price_cents: 0 }) });
  await call(token, "my_bookings", {});
}

async function run(): Promise<void> {
  const ready = async () => (await fetch(`${SITE}/robots.txt`).catch(() => null))?.ok ?? false;
  for (const deadline = Date.now() + 30_000; !(await ready()); await Bun.sleep(200)) {
    if (Date.now() > deadline || site.exitCode !== null) throw new Error("The site did not start.");
  }
  const calendars = await setUp(await tokenFor("owner"));
  took.clear();
  const until = Date.now() + seconds * 1000;
  const guests = { count: 0 };
  await Promise.all(
    Array.from({ length: together }, async () => {
      while (Date.now() < until) await guest(calendars, guests.count++);
    })
  );
  console.log(`${guests.count} guests in ${seconds} s, ${together} at once. As the guest sees it, in ms:`);
  const at = (sorted: number[], share: number) => Math.round((sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? 0) * 10) / 10;
  console.table(
    Object.fromEntries(
      [...took].map(([what, ms]) => {
        const sorted = ms.toSorted((a, b) => a - b);
        return [what, { count: ms.length, average: at([ms.reduce((a, b) => a + b, 0) / ms.length], 0), p50: at(sorted, 0.5), p95: at(sorted, 0.95), p99: at(sorted, 0.99) }];
      })
    )
  );
  if (process.argv.includes("--keep")) {
    console.log(`\nStill running: ${SITE}/search?near=Cologne  (Ctrl-C stops it)`);
    await site.exited;
  } else await Bun.sleep(6000); // the last spans leave the site every 5 s
}

const failed = await run().then(
  () => null,
  (err: unknown) => err
);
stop();
if (failed) console.error(failed);
process.exit(failed ? 1 : 0);
