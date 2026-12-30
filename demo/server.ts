// First, before anything reads the sign-in settings it fills in.
import "@open-deltat/examples/lib/own-sign-in-env";
import "@open-deltat/examples/lib/data-files";
import { createServer } from "node:http";
import { parse } from "node:url";
import next from "next";
import { WebSocketServer, type WebSocket } from "ws";
import { z } from "zod";
import { dt, dtPublic } from "@open-deltat/examples/lib/deltat";
import { trackBookings } from "@open-deltat/examples/lib/session-bookings";
import { publicRegistry } from "@open-deltat/examples/lib/public-registry";
import * as bookable from "@open-deltat/examples/lib/bookable-service";
import { forwardChanges } from "@open-deltat/examples/lib/live-changes";
import { rollOpenHours } from "@open-deltat/examples/lib/owned-calendar-service";
import { bookingDetails } from "@open-deltat/examples/lib/booking-details-live";
import { cancelling } from "@open-deltat/examples/lib/cancelling-live";
import { addressBlock } from "@open-deltat/examples/lib/address-block";
import { guestMail } from "@open-deltat/examples/lib/guest-mail-live";
import { holdBudget } from "@open-deltat/examples/lib/hold-budget";
import { openHolds } from "@open-deltat/examples/lib/open-holds-live";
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
// link — and stream its bookings or write to it. The demo tenant is seeded fixtures, open by design.
function mayAccess(resourceId: string, database: string | undefined): boolean {
  if (database !== "public") return ownSite() === null;
  // A socket can't tell who it is, and one that is not open yet exists only for its owner.
  return publicRegistry.get(resourceId)?.notOpenYet === null;
}

const dev = process.env.NODE_ENV !== "production";
const port = parseInt(process.env.PORT || "3000", 10);

// Stream guard (server-authoritative, a browser timer can't be trusted). Each /ws stream is closed
// after STREAM_MAX_AGE_MS so nobody can squat a live connection; the client is warned
// STREAM_WARN_MS before so it can offer a one-tap "keep watching". Per-IP / total caps bound a
// flood. 0 disables a limit. (deltat has its own per-connection guard for direct-pgwire attackers;
// this is the per-browser-session control deltat can't do, since porsager multiplexes all browser
// sockets onto one deltat connection.)
const STREAM_MAX_AGE_MS = parseInt(process.env.STREAM_MAX_AGE_MS || "300000", 10); // 5 min
const STREAM_WARN_MS = parseInt(process.env.STREAM_WARN_MS || "60000", 10); // warn 60s before
const MAX_WS_PER_IP = parseInt(process.env.MAX_WS_PER_IP || "20", 10);
const MAX_WS_TOTAL = parseInt(process.env.MAX_WS_TOTAL || "800", 10);
const POLICY_CLOSE = 4002; // app-defined close code: "closed by server stream policy" (don't auto-reconnect)
// X-Forwarded-For is only trustworthy behind a proxy that overwrites it. The shipped compose
// publishes port 3000 directly, so default to OFF and key the per-IP cap on the real socket address,
// otherwise a single host forges a fresh XFF per upgrade and walks past MAX_WS_PER_IP.
const TRUST_PROXY = process.env.TRUST_PROXY === "1" || process.env.TRUST_PROXY === "true";

const wsIp = new WeakMap<WebSocket, string>();
const perIp = new Map<string, number>();
let wsTotal = 0;

// Read here, before anybody is answered: an address in NETWORK_SERVERS that is none stops the start.
const network = networkCopies();

const app = next({ dev });
const handle = app.getRequestHandler();

// The WebSocket wire protocol, validated at the boundary so untrusted JSON never reaches deltat as
// an unchecked `any`. The first message opens a live subscription (and optionally a hold); later
// messages confirm it. deltat enforces the semantic limits on the values (span/timestamp ranges).
const InitMessage = z.discriminatedUnion("type", [
  z.object({ type: z.literal("subscribe"), resourceId: z.string().min(1).max(64), database: z.string().max(64).optional() }),
  z.object({
    type: z.literal("hold"),
    resourceId: z.string().min(1).max(64),
    database: z.string().max(64).optional(),
    start: z.number().int(),
    end: z.number().int(),
  }),
]);
const ConfirmMessage = z.object({ type: z.literal("confirm"), label: z.string().max(10_000).optional() });

type InitMessage = z.infer<typeof InitMessage>;
type ConfirmMessage = z.infer<typeof ConfirmMessage>;

interface WsState {
  unlisten: (() => Promise<void>) | null;
  holdId: string | null;
  resourceId: string | null;
  database: string | undefined;
  client: typeof dt;
  start: number | null;
  end: number | null;
}

async function handleInit(ws: WebSocket, state: WsState, msg: InitMessage) {
  if (!mayAccess(msg.resourceId, msg.database)) {
    throw new Error("Unknown bookable");
  }
  state.resourceId = msg.resourceId;
  state.database = msg.database;
  const client = clientFor(msg.database);
  state.client = client;

  state.unlisten = await forwardChanges(
    (resourceId, onEvent) => client.events.listen(resourceId, onEvent),
    msg.resourceId,
    (frame) => {
      if (ws.readyState === ws.OPEN) ws.send(frame);
    }
  );

  if (msg.type === "hold") {
    state.start = msg.start;
    state.end = msg.end;
    // A real person's calendar goes through the service's gate, as the confirm path below does:
    // placing the hold directly would let a request-only calendar be booked around its owner.
    if (state.database === "public") {
      // This socket cannot see the site session, so it asks as signed out: where the owner wants an
      // account, the hold is refused here and the booking page's own path (which can) is the way in.
      if (bookable.holdNeedsSignIn(publicRegistry.get(msg.resourceId), false)) {
        throw new Error("Sign in to book this time.");
      }
      if (holdBudget.ask({ account: null, address: wsIp.get(ws) ?? "unknown" }) !== "allowed") throw new Error("Too many holds just now. Try again later.");
      const held = await bookable.holdSlot(
        { dt: state.client, registry: publicRegistry, details: bookingDetails, openHolds, payments },
        msg.resourceId,
        msg.start,
        msg.end,
        null
      );
      if (!held.ok) throw new Error(held.error);
      state.holdId = held.value.holdId;
      return;
    }
    const hold = await state.client.holds.place({
      resourceId: msg.resourceId,
      start: msg.start,
      end: msg.end,
      expiresAt: Date.now() + 300_000,
    });
    state.holdId = hold.id;
  }
}

async function handleConfirm(ws: WebSocket, state: WsState, msg: ConfirmMessage) {
  if (!state.holdId || !state.resourceId || state.start == null || state.end == null) {
    ws.send(JSON.stringify({ type: "error", message: "No active hold to confirm" }));
    return;
  }

  try {
    const holdId = state.holdId;
    state.holdId = null;

    // A real person's calendar goes through the same service the HTTP booking path uses, so the
    // booker's name goes to booking-details, never into the kernel, and the hold is committed
    // atomically rather than released-then-rebooked. Demo fixtures keep the legacy path.
    if (state.database === "public") {
      const result = await bookable.commitHold(
        { dt: state.client, registry: publicRegistry, details: bookingDetails, openHolds, payments, mail: guestMail },
        state.resourceId,
        holdId,
        msg.label ?? "",
        null,
        null
      );
      if (!result.ok) {
        ws.send(JSON.stringify({ type: "error", message: result.error }));
        return;
      }
      ws.send(JSON.stringify({ type: "confirmed", booking: { id: result.value.bookingId } }));
      return;
    }

    // Release the hold BEFORE booking: deltat treats an active hold as a conflict, so
    // booking the same span while the hold is still live rejects the booking against the
    // client's own hold (same root cause as the seat-batch path).
    try { await state.client.holds.release(holdId); } catch {}

    const [booking] = await state.client.bookings.create([{
      resourceId: state.resourceId,
      start: state.start,
      end: state.end,
      label: msg.label || undefined,
    }]);

    // Self-clean like every other demo booking: the WS path has no visitor cookie, so register it
    // under a shared "ws" key and let the module reaper cancel it after the short TTL.
    trackBookings("ws", [booking], Date.now());

    ws.send(JSON.stringify({ type: "confirmed", booking }));
  } catch (err) {
    ws.send(JSON.stringify({ type: "error", message: String(err) }));
  }
}

async function handleClose(state: WsState) {
  if (state.holdId) {
    try { await state.client.holds.release(state.holdId); } catch {}
    state.holdId = null;
  }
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
    perIp.set(ip, (perIp.get(ip) ?? 0) + 1);
    wsTotal += 1;
    wss.emit("connection", ws);
  });
});

wss.on("connection", (ws) => {
  const state: WsState = { unlisten: null, holdId: null, resourceId: null, database: undefined, client: dt, start: null, end: null };
  let initialized = false;
  let initStarted = false;

  ws.on("message", async (raw) => {
    try {
      const json: unknown = JSON.parse(String(raw));

      if (!initialized) {
        // One init per socket. initStarted gates re-entry while the awaited init is in flight, so a
        // second frame can't open a second subscription/hold; initialized flips only after init
        // succeeds, so a failed init still hits the `if (!initialized) ws.close()` path below.
        if (initStarted) return;
        initStarted = true;
        await handleInit(ws, state, InitMessage.parse(json));
        initialized = true;
        // If the socket closed while init was awaiting, ws.on("close") already ran against an
        // unpopulated state and released nothing; clean up the now-assigned hold/listener here so
        // neither leaks until expiry.
        if (ws.readyState !== ws.OPEN) await handleClose(state);
        return;
      }

      await handleConfirm(ws, state, ConfirmMessage.parse(json));
    } catch (err) {
      ws.send(JSON.stringify({ type: "error", message: String(err) }));
      if (!initialized) ws.close();
    }
  });

  // Server-authoritative stream lifetime: warn, then close by policy. The client is told via a
  // `__expiring` frame so it can offer "keep watching" (a fresh subscribe), and on close it gets the
  // POLICY_CLOSE code so it pauses instead of reconnect-storming.
  const warnTimer =
    STREAM_MAX_AGE_MS > 0
      ? setTimeout(() => {
          if (ws.readyState === ws.OPEN) {
            ws.send(JSON.stringify({ type: "__expiring", seconds: Math.round(STREAM_WARN_MS / 1000) }));
          }
        }, Math.max(0, STREAM_MAX_AGE_MS - STREAM_WARN_MS))
      : null;
  const closeTimer =
    STREAM_MAX_AGE_MS > 0
      ? setTimeout(() => {
          if (ws.readyState === ws.OPEN) {
            ws.send(JSON.stringify({ type: "__closing" }));
            ws.close(POLICY_CLOSE, "stream age limit");
          }
        }, STREAM_MAX_AGE_MS)
      : null;

  const ping = setInterval(() => {
    if (ws.readyState === ws.OPEN) ws.ping();
    else clearInterval(ping);
  }, 30_000);

  ws.on("close", () => {
    handleClose(state);
    clearInterval(ping);
    if (warnTimer) clearTimeout(warnTimer);
    if (closeTimer) clearTimeout(closeTimer);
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

// A save writes open hours HORIZON_DAYS ahead and nothing else does, so a calendar nobody re-saves
// would stop taking bookings two months on. This rewrites every calendar's window from its stored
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
