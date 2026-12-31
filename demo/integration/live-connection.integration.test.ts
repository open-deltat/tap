/**
 * What a browser may do over /ws, asked of the real server.ts in front of a real deltat: on a calendar
 * somebody owns it only hears that something changed. On the demos it also holds and books.
 *
 * Gated on DELTAT_INTEGRATION_PORT like the suites in packages/examples/integration.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DeltaT } from "@open-deltat/client";
import { openBookableRegistry } from "@open-deltat/examples/lib/public-bookables";

const PORT = process.env.DELTAT_INTEGRATION_PORT;
const HOST = process.env.DELTAT_INTEGRATION_HOST ?? "127.0.0.1";
const PASSWORD = process.env.DELTAT_INTEGRATION_PASSWORD ?? "deltat";
const HOUR = 3_600_000;
const START = Math.ceil(Date.now() / HOUR) * HOUR + 24 * HOUR;
const span = { start: START, end: START + HOUR };

const tenant = () => `live${randomUUID().replace(/-/g, "")}`;
const connect = (database: string) => new DeltaT({ host: HOST, port: Number(PORT), database, password: PASSWORD });

async function startSite() {
  const data = mkdtempSync(join(tmpdir(), "live-connection-"));
  const names = { demo: tenant(), real: tenant() };
  const demo = connect(names.demo);
  const real = connect(names.real);

  const seat = await demo.resources.create({ name: "Seat 1" });
  const calendar = await real.resources.create({ name: "Dentist" });
  await demo.rules.create([{ resourceId: seat.id, ...span, blocking: false }]);
  await real.rules.create([{ resourceId: calendar.id, ...span, blocking: false }]);

  // Free and open to people without an account: the calendar that has nothing else in the way.
  const file = join(data, "public-bookables.json");
  const registry = openBookableRegistry(file);
  registry.register({ id: calendar.id, name: "Dentist", slotMinutes: 60, timezone: "UTC", owner: "https://issuer.test#owner" });
  registry.updateOwned(calendar.id, "https://issuer.test#owner", { requireLoginToBook: false });

  const free = Bun.serve({ port: 0, fetch: () => new Response() });
  const port = free.port;
  await free.stop(true);
  const server = Bun.spawn([process.execPath, "run", "server.ts"], {
    cwd: join(import.meta.dir, ".."),
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      NODE_ENV: "development",
      NEXT_TELEMETRY_DISABLED: "1",
      PORT: String(port),
      DELTAT_HOST: HOST,
      DELTAT_PORT: PORT,
      DELTAT_PASSWORD: PASSWORD,
      DELTAT_DB: names.demo,
      DELTAT_PUBLIC_DB: names.real,
      PUBLIC_BOOKABLES_PATH: file,
      ...Object.fromEntries(
        ["ACCOUNTS", "BOOKING_DETAILS", "BOOKING_PASSES", "CANCELLING", "GUEST_MAIL", "IDENTITY_LINKS", "IMPORTS", "LISTING_KEY", "MEETING_REQUESTS", "OPEN_HOLDS", "PURCHASES", "SAVED_CARDS", "SELLER_ACCOUNTS", "SIGN_INS", "SIGN_IN_KEYS", "STORE"].map(
          (name) => [`${name}_PATH`, join(data, `${name.toLowerCase()}.json`)]
        )
      ),
    },
    stdout: "pipe",
    stderr: "inherit",
  });
  const lines = server.stdout.pipeThrough(new TextDecoderStream()).getReader();
  const heard: string[] = [];
  while (!heard.join("").includes("Ready on")) {
    const { value, done } = await lines.read();
    if (done) throw new Error(`The site did not start:\n${heard.join("")}`);
    heard.push(value);
  }
  void (async () => {
    while (!(await lines.read()).done); // or its output fills the pipe and it stands still
  })();

  return {
    demo,
    real,
    seat: seat.id,
    calendar: calendar.id,
    url: `ws://127.0.0.1:${port}/ws`,
    async stop() {
      server.kill();
      await server.exited;
      await Promise.all([demo.close(), real.close()]);
      rmSync(data, { recursive: true, force: true });
    },
  };
}

type Frame = { type: string; message?: string };

/** One browser: what it sends, and the first thing it is told that is `wanted`. */
async function browser(url: string) {
  const ws = new WebSocket(url);
  const frames: Frame[] = [];
  const waiting: { check: (() => void) | null } = { check: null };
  ws.onmessage = (e) => {
    frames.push(JSON.parse(String(e.data)));
    waiting.check?.();
  };
  await new Promise((opened, failed) => {
    ws.onopen = opened;
    ws.onerror = failed;
  });
  return {
    send: (message: object) => ws.send(JSON.stringify(message)),
    hears: (wanted: (frame: Frame) => boolean) =>
      new Promise<Frame>((resolve) => {
        waiting.check = () => {
          const found = frames.find(wanted);
          if (found) resolve(found);
        };
        waiting.check();
      }),
    close: () => ws.close(),
  };
}

const answer = (f: Frame) => f.type === "error" || f.type === "confirmed";
const changed = (f: Frame) => f.type === "changed";
const held = (f: Frame) => f.type === "held";

describe.skipIf(!PORT)("the live connection", () => {
  const running: { site: Awaited<ReturnType<typeof startSite>> | null } = { site: null };
  const site = () => {
    if (!running.site) throw new Error("the site is not running");
    return running.site;
  };
  beforeAll(async () => {
    running.site = await startSite();
  }, 60_000);
  afterAll(async () => {
    await running.site?.stop();
  });

  /** Nothing may be off sale afterwards: a refusal that comes after the hold is none. */
  const untouched = async () => {
    const { real, calendar } = site();
    expect(await real.holds.get(calendar)).toEqual([]);
    expect(await real.bookings.get(calendar)).toEqual([]);
  };

  test("refuses to hold a time on a real calendar", async () => {
    const page = await browser(site().url);
    page.send({ type: "hold", database: "public", places: [site().calendar], ...span });
    expect(await page.hears(answer)).toEqual({ type: "error", message: "Error: This connection only shows changes. Book on the calendar's own page." });
    await untouched();
    page.close();
  });

  test("refuses to book on a real calendar it is watching, and still shows its changes", async () => {
    const { real, calendar, url } = site();
    const page = await browser(url);
    page.send({ type: "subscribe", database: "public", resourceId: calendar });
    await Bun.sleep(500);
    page.send({ type: "confirm", label: "Anna" });
    expect((await page.hears(answer)).type).toBe("error");
    await untouched();

    const hold = await real.holds.place({ resourceId: calendar, ...span, expiresAt: Date.now() + 60_000 });
    expect(await page.hears(changed)).toEqual({ type: "changed" });
    await real.holds.release(hold.id);
    page.close();
  });

  test("a calendar somebody owns cannot be held by leaving out whose it is", async () => {
    const page = await browser(site().url);
    page.send({ type: "hold", places: [site().calendar], ...span });
    expect((await page.hears(answer)).type).toBe("error");
    await untouched();
    page.close();
  });

  test("still holds and books on a demo, and whoever watches sees both", async () => {
    const { demo, seat, url } = site();
    const [page, watcher] = [await browser(url), await browser(url)];
    watcher.send({ type: "subscribe", resourceId: seat });
    await Bun.sleep(500);
    page.send({ type: "hold", places: [seat], ...span });
    await page.hears(held);
    await watcher.hears(changed);
    expect(await demo.holds.get(seat)).toHaveLength(1);
    const other = await browser(url);
    other.send({ type: "hold", places: [seat], ...span });
    expect((await other.hears(answer)).type).toBe("error");
    page.send({ type: "confirm", label: "Anna" });
    expect((await page.hears(answer)).type).toBe("confirmed");
    expect(await demo.bookings.get(seat)).toHaveLength(1);
    for (const open of [page, watcher, other]) open.close();
  });

  test("still gives a demo seat back when the browser goes away", async () => {
    const { demo, url } = site();
    const other = await demo.resources.create({ name: "Seat 2" });
    await demo.rules.create([{ resourceId: other.id, ...span, blocking: false }]);
    const page = await browser(url);
    page.send({ type: "hold", places: [other.id], ...span });
    await page.hears(held);
    expect(await demo.holds.get(other.id)).toHaveLength(1);
    page.close();
    const until = Date.now() + 3_000;
    while ((await demo.holds.get(other.id)).length > 0 && Date.now() < until) await Bun.sleep(50);
    expect(await demo.holds.get(other.id)).toEqual([]);
  });
});
