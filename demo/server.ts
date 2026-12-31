// First, before anything reads the sign-in settings it fills in.
import "@open-deltat/examples/lib/own-sign-in-env";
import "@open-deltat/examples/lib/data-files-live";
import { createServer } from "node:http";
import { parse } from "node:url";
import next from "next";
import { WebSocketServer, type WebSocket } from "ws";
import { z } from "zod";
import { dt, dtPublic } from "@open-deltat/examples/lib/deltat";
import { demoBudget } from "@open-deltat/examples/lib/demo-limits";
import { HoldMessage, openHoldLine } from "@open-deltat/examples/lib/hold-line";
import { trackBookings } from "@open-deltat/examples/lib/session-bookings";
import { VISITOR_COOKIE } from "@open-deltat/examples/lib/visitor";
import { publicRegistry } from "@open-deltat/examples/lib/public-registry";
import { isOwnersOnly } from "@open-deltat/examples/lib/public-bookables";
import { forwardChanges } from "@open-deltat/examples/lib/live-changes";
import { rollOpenHours } from "@open-deltat/examples/lib/owned-calendar-service";
import { bookingDetails } from "@open-deltat/examples/lib/booking-details-live";
import { examples } from "@open-deltat/examples/lib/examples-live";
import { cancelling } from "@open-deltat/examples/lib/cancelling-live";
import { addressBlock, trustsProxy } from "@open-deltat/examples/lib/address-block";
import { blocks } from "@open-deltat/examples/lib/blocks-live";
import { guestMail } from "@open-deltat/examples/lib/guest-mail-live";
import { payments } from "@open-deltat/examples/lib/payments-live";
import { nameHub, startName } from "@open-deltat/examples/lib/names-live";
import { NAMES_PATH } from "@open-deltat/examples/lib/name-wire";
import { imports } from "@open-deltat/examples/lib/import/imports-live";
import { stillTaken } from "@open-deltat/examples/lib/import/still-taken-live";
import { networkCopies } from "@open-deltat/examples/lib/network-live";
import { notOnOwnSite, ownSite } from "@open-deltat/examples/lib/own-site";
import { startOwnSignIn } from "@open-deltat/examples/lib/own-sign-in-live";
import { nameDoor } from "./lib/name-door";

// A subscription names its tenant; only these two exist. Default is the demo tenant (the examples'
// resources); user-owned calendars live in the public tenant. An unknown value maps to demo rather
// than erroring, so an old client keeps working.
function clientFor(database: string | undefined) {
  return database === "public" ? dtPublic : dt;
}

// The public tenant holds calendars real people own, so a socket may only touch one that is actually
// a registered bookable (the registry is the list of things published for booking). Without this an
// unauthenticated stranger could name any resource id — they are visible in every /b/<id> share
// link — and watch it. The demo tenant is seeded fixtures, open by design.
function mayAccess(resourceId: string, database: string | undefined): boolean {
  if (database !== "public") return ownSite() === null;
  // A socket can't tell who it is, and what exists only for its owner is shown to nobody else.
  const record = publicRegistry.get(resourceId);
  return record !== undefined && !isOwnersOnly(record);
}

const dev = process.env.NODE_ENV !== "production";
const port = parseInt(process.env.PORT || "3000", 10);

// Stream guard (server-authoritative, a browser timer can't be trusted). Each /ws stream is closed
// after STREAM_MAX_AGE_MS so nobody can squat a live connection; the client is warned
// STREAM_WARN_MS before, and opens another one while somebody is using the page. A connection that
// holds something counts from its last hold. Per-IP / total caps bound a flood. 0 disables a limit.
// (deltat has its own per-connection guard for direct-pgwire attackers; this is the
// per-browser-session control deltat can't do, since porsager multiplexes all browser sockets onto
// one deltat connection.)
const STREAM_MAX_AGE_MS = parseInt(process.env.STREAM_MAX_AGE_MS || "300000", 10); // 5 min
const STREAM_WARN_MS = parseInt(process.env.STREAM_WARN_MS || "60000", 10); // warn 60s before
const MAX_WS_PER_IP = parseInt(process.env.MAX_WS_PER_IP || "20", 10);
const MAX_WS_TOTAL = parseInt(process.env.MAX_WS_TOTAL || "800", 10);
const POLICY_CLOSE = 4002; // app-defined close code: "closed by server stream policy" (don't reconnect unless somebody is there)
// X-Forwarded-For is only trustworthy behind a proxy that overwrites it. The shipped compose
// publishes port 3000 directly, so default to OFF and key the per-IP cap on the real socket address,
// otherwise a single host forges a fresh XFF per upgrade and walks past MAX_WS_PER_IP.
const TRUST_PROXY = trustsProxy();
if (!TRUST_PROXY) console.log("TRUST_PROXY is not set, so no internet address is blocked for being too fast. Accounts are.");

const wsIp = new WeakMap<WebSocket, string>();
const wsVisitor = new WeakMap<WebSocket, string>();
const perIp = new Map<string, number>();
let wsTotal = 0;

// Read here, before anybody is answered: an address in NETWORK_SERVERS that is none stops the start.
const network = networkCopies();

const app = next({ dev });
const handle = app.getRequestHandler();

// The WebSocket wire protocol, validated at the boundary so untrusted JSON never reaches deltat as
// an unchecked `any`. A connection either watches a calendar or, on a demo, holds and books places
// (hold-line.ts). Its first message says which.
const FirstMessage = z.union([
  z.object({ type: z.literal("subscribe"), resourceId: z.string().min(1).max(64), database: z.string().max(64).optional() }),
  HoldMessage,
]);

interface WsState {
  unlisten: (() => Promise<void>) | null;
  holds: ReturnType<typeof openHoldLine> | null;
}

async function watch(ws: WebSocket, state: WsState, { resourceId, database }: { resourceId: string; database?: string }) {
  if (!mayAccess(resourceId, database)) {
    throw new Error("Unknown bookable");
  }
  const client = clientFor(database);
  state.unlisten = await forwardChanges(
    (id, onEvent) => client.events.listen(id, onEvent),
    resourceId,
    (frame) => {
      if (ws.readyState === ws.OPEN) ws.send(frame);
    }
  );
}

function openHolds(ws: WebSocket, onHeld: () => void) {
  if (ownSite()) throw new Error("Unknown bookable");
  return openHoldLine({
    dt,
    spend: (count) => demoBudget(wsIp.get(ws) ?? "unknown", count),
    send: (answer) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(answer));
    },
    onHeld,
    // Self-clean like every other demo booking.
    onBooked: (bookings) => trackBookings(wsVisitor.get(ws) ?? "no-cookie", bookings, Date.now()),
  });
}

async function handleClose(state: WsState) {
  await state.holds?.close();
  if (state.unlisten) {
    try { await state.unlisten(); } catch {}
    state.unlisten = null;
  }
}

await app.prepare();
const signIn = await startOwnSignIn(clientIp);

const server = createServer(async (req, res) => {
  // Where anybody can sign up, limits by address are what holds (hold-budget.ts), and the pages know
  // the address from this header alone: without a proxy that sets it, a visitor could write their own.
  if (signIn) req.headers["x-forwarded-for"] = clientIp(req);
  const url = parse(req.url ?? "/", true);
  const pathname = url.pathname ?? "/";
  // Our docs, demos and prices are not part of a site somebody else runs.
  if (ownSite() && notOnOwnSite(pathname)) return handle(req, res, parse("/not-on-this-site", true));
  const answered = await signIn?.handle(req, res, pathname).catch((err: unknown) => {
    console.error("[sign-in]", err);
    if (!res.headersSent) res.writeHead(500);
    res.end("Sign-in is not working just now. Try again in a minute.");
    return true;
  });
  if (!answered) return handle(req, res, url);
});

const wss = new WebSocketServer({ noServer: true });

function clientIp(req: { headers: Record<string, string | string[] | undefined>; socket: { remoteAddress?: string } }): string {
  if (TRUST_PROXY) {
    const fwd = req.headers["x-forwarded-for"];
    if (typeof fwd === "string" && fwd.length > 0) return fwd.split(",")[0].trim();
  }
  return req.socket.remoteAddress ?? "unknown";
}

const names = nameHub();
const enterNames = nameDoor(names, (req) => addressBlock(clientIp(req)));
if (names && !TRUST_PROXY && !dev) console.warn("TRUST_PROXY is not set: behind a proxy, every server that calls in seems to come from one address, and only the first few are let in");

server.on("upgrade", (req, socket, head) => {
  const { pathname } = parse(req.url ?? "/");
  if (pathname === NAMES_PATH) return enterNames(req, socket, head);
  if (pathname !== "/ws") return;
  const ip = addressBlock(clientIp(req));
  if ((MAX_WS_TOTAL > 0 && wsTotal >= MAX_WS_TOTAL) || (MAX_WS_PER_IP > 0 && (perIp.get(ip) ?? 0) >= MAX_WS_PER_IP)) {
    socket.write("HTTP/1.1 429 Too Many Requests\r\n\r\n");
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    wsIp.set(ws, ip);
    const visitor = req.headers.cookie?.split("; ").find((c) => c.startsWith(`${VISITOR_COOKIE}=`));
    if (visitor) wsVisitor.set(ws, visitor.slice(VISITOR_COOKIE.length + 1));
    perIp.set(ip, (perIp.get(ip) ?? 0) + 1);
    wsTotal += 1;
    wss.emit("connection", ws);
  });
});

wss.on("connection", (ws) => {
  const state: WsState = { unlisten: null, holds: null };
  let initialized = false;
  let initStarted = false;

  // Server-authoritative stream lifetime: warn, then close by policy. The client is told via a
  // `__expiring` frame, and on close it gets the POLICY_CLOSE code so it pauses instead of
  // reconnect-storming when nobody is there.
  let timers: ReturnType<typeof setTimeout>[] = [];
  const startLifetime = () => {
    timers.forEach(clearTimeout);
    if (STREAM_MAX_AGE_MS <= 0) return;
    timers = [
      setTimeout(() => {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: "__expiring", seconds: Math.round(STREAM_WARN_MS / 1000) }));
      }, Math.max(0, STREAM_MAX_AGE_MS - STREAM_WARN_MS)),
      setTimeout(() => {
        if (ws.readyState !== ws.OPEN) return;
        ws.send(JSON.stringify({ type: "__closing" }));
        ws.close(POLICY_CLOSE, "stream age limit");
      }, STREAM_MAX_AGE_MS),
    ];
  };
  startLifetime();

  ws.on("message", async (raw) => {
    try {
      const json: unknown = JSON.parse(String(raw));
      if (state.holds) return await state.holds.take(HoldMessage.parse(json));

      if (!initialized) {
        // One init per socket. initStarted gates re-entry while the awaited init is in flight, so a
        // second frame can't open a second subscription; initialized flips only after init
        // succeeds, so a failed init still hits the `if (!initialized) ws.close()` path below.
        if (initStarted) return;
        initStarted = true;
        const first = FirstMessage.parse(json);
        if (first.type !== "subscribe") {
          // A socket can't tell who it is, so on a real person's calendar it takes nothing off sale. The booking
          // page and the assistants' tools know the account, and they are the ways in.
          if (first.type === "hold" && first.database === "public") throw new Error("This connection only shows changes. Book on the calendar's own page.");
          state.holds = openHolds(ws, startLifetime);
          initialized = true;
          return await state.holds.take(first);
        }
        await watch(ws, state, first);
        initialized = true;
        // If the socket closed while init was awaiting, ws.on("close") already ran against an
        // unpopulated state; clean up the now-assigned listener here so it doesn't leak.
        if (ws.readyState !== ws.OPEN) await handleClose(state);
        return;
      }

      throw new Error("This connection only shows changes.");
    } catch (err) {
      ws.send(JSON.stringify({ type: "error", message: String(err) }));
      if (!initialized) ws.close();
    }
  });

  const ping = setInterval(() => {
    if (ws.readyState === ws.OPEN) ws.ping();
    else clearInterval(ping);
  }, 30_000);

  ws.on("close", () => {
    handleClose(state);
    clearInterval(ping);
    timers.forEach(clearTimeout);
    const ip = wsIp.get(ws);
    if (ip) {
      const n = (perIp.get(ip) ?? 1) - 1;
      if (n <= 0) perIp.delete(ip);
      else perIp.set(ip, n);
      wsTotal = Math.max(0, wsTotal - 1);
    }
  });
});

server.listen(port, () => {
  console.log(`> Ready on http://localhost:${port}`);
  void startName().catch((err: unknown) => console.error(`the name of this site could not be set up: ${String(err)}`));
});

// A save writes open hours only as far as the calendar's own rules reach and nothing else does, so a
// calendar nobody re-saves would stop taking bookings once that has passed. This rewrites every calendar's window from its stored
// pattern: once now (each deploy restarts the clock on a missed day) and then daily. A missed run
// costs nothing while the window still has weeks left.
const ROLL_EVERY_MS = 86_400_000;
async function rollForward(): Promise<void> {
  const report = await rollOpenHours({ dt: dtPublic, registry: publicRegistry, now: Date.now }).catch(
    (err: unknown) => ({ rolled: [], failed: [{ id: "(all)", error: String(err) }] })
  );
  console.log(`open hours rolled forward: ${report.rolled.length} calendars, ${report.failed.length} failed`);
  report.failed.forEach((f) => console.error(`open hours roll failed for ${f.id}: ${f.error}`));
}
void rollForward();
setInterval(() => void rollForward(), ROLL_EVERY_MS);

// Booking details whose kernel booking is gone (cancelled, collected after the retention window, or
// on a deleted calendar) are removed on the same schedule. A calendar no longer registered has no
// bookings to keep a person for; one whose read fails keeps its rows until the next run.
async function sweepDetails(): Promise<void> {
  const removed = await bookingDetails
    .sweep(async (calendarId) =>
      publicRegistry.get(calendarId) ? new Set((await dtPublic.bookings.get(calendarId)).map((b) => b.id)) : new Set<string>()
    )
    .catch((err: unknown) => {
      console.error(`booking details sweep failed: ${String(err)}`);
      return 0;
    });
  console.log(`booking details swept: ${removed} removed`);
}
void sweepDetails();
setInterval(() => void sweepDetails(), ROLL_EVERY_MS);

// Often, because an internet address is kept no longer than its block needs.
const FORGET_BLOCKS_EVERY_MS = 10 * 60_000;
function forgetBlocks(): void {
  try {
    blocks.sweep();
  } catch (err) {
    console.error(`old blocks were not removed: ${String(err)}`);
  }
}
forgetBlocks();
setInterval(forgetBlocks, FORGET_BLOCKS_EVERY_MS);

const removeOldExamples = () => examples.removeOld().catch((err: unknown) => console.error(`old examples were not removed: ${String(err)}`));
void removeOldExamples();
setInterval(() => void removeOldExamples(), ROLL_EVERY_MS);

// Payments that a closed tab, a lost reply or a restart left halfway, and refunds after a cancel. One
// run after the other: the next is planned only once this one is done.
const SETTLE_EVERY_MS = 10_000;
async function settlePayments(): Promise<void> {
  await payments.settleAll().catch((err: unknown) => console.error(`payments could not be settled: ${String(err)}`));
  setTimeout(() => void settlePayments(), SETTLE_EVERY_MS);
}
void settlePayments();

// Groups of tables or seats whose cancel a restart, or an outage of deltat, left halfway.
async function finishCancels(): Promise<void> {
  await cancelling.finish().catch((err: unknown) => console.error(`cancels could not be finished: ${String(err)}`));
  // And the times that a cancel left to another entry of an old calendar.
  await stillTaken.finish().catch((err: unknown) => console.error(`old entries could not get their time: ${String(err)}`));
  setTimeout(() => void finishCancels(), SETTLE_EVERY_MS);
}
void finishCancels();

// Messages to guests that a restart, or a mail server that was down, left waiting.
async function sendGuestMail(): Promise<void> {
  await guestMail.run().catch((err: unknown) => console.error(`messages to guests could not be sent: ${String(err)}`));
  setTimeout(() => void sendGuestMail(), SETTLE_EVERY_MS);
}
void sendGuestMail();

// The listings of the servers this search was told about. Every search looks at the copies, never at them.
const READ_NETWORK_EVERY_MS = 300_000;
async function readNetwork(): Promise<void> {
  await network.refresh();
  const troubled = network.states().filter((s) => s.trouble !== null || s.withheld.length > 0);
  troubled.forEach((s) => console.log(`network: ${s.address} ${s.trouble ?? `withheld ${JSON.stringify(s.withheld)}`}`));
  setTimeout(() => void readNetwork(), READ_NETWORK_EVERY_MS);
}
void readNetwork();

// A refund can still fail weeks after Stripe accepted it, for example when the owner's balance is empty.
async function recheckRefunds(): Promise<void> {
  await payments.recheckRefunds().catch((err: unknown) => console.error(`refunds could not be checked: ${String(err)}`));
}
void recheckRefunds();
setInterval(() => void recheckRefunds(), ROLL_EVERY_MS);

// Calendars brought over from elsewhere: what a restart, or an outage of deltat, cut off while they were
// made, opened or taken back. Not one run after the other: it looks itself whose turn it is.
const finishImports = () => void imports.finish().catch((err: unknown) => console.error(`imports could not be finished: ${String(err)}`));
finishImports();
setInterval(finishImports, SETTLE_EVERY_MS);
