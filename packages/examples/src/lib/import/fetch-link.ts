import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { isIP } from "node:net";
import ipaddr from "ipaddr.js";
import { MAX_SOURCE_BYTES, TOO_BIG } from "./read-source";
import type { Read } from "./source";

// Fetching a link somebody else typed, from inside our own network. Without care that is a way to
// reach what only this server can: its database, its neighbours, the cloud's own address for
// secrets. So the name is looked up here, every address it has must be a public one, and the
// connection goes to exactly the address that was checked: asking for the name a second time could
// get another answer. The same for every redirect.

const TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 4;

const NOT_A_LINK = "That is not a link to a calendar. It starts with https:// or webcal://.";
const NOT_PUBLIC = "That link does not lead to a public address, so it was not opened.";
const NOT_REACHED = "Nothing answered at that link. Check it, or give us the file instead.";
const TOO_SLOW = "That link took too long to answer. Try again, or give us the file instead.";
const refusedWith = (status: number) =>
  status === 401 || status === 403 || status === 404 || status === 410
    ? "That link does not open. It may have been reset or needs a sign-in. Copy the calendar's secret or public iCal address again."
    : `The other side answered with an error (${status}). Try again later, or give us the file instead.`;

/** An address anyone on the internet can reach. Everything else, known or not, is refused. */
export function isPublicAddress(address: string): boolean {
  if (!ipaddr.isValid(address)) return false;
  // Reads ::ffff:10.0.0.1 as the 10.0.0.1 it means.
  const meant = ipaddr.process(address);
  // Public IPv6 addresses are handed out from 2000::/3 only. The library calls more than those public: ::7f00:1, an old way to write 127.0.0.1.
  return meant.range() === "unicast" && (meant.kind() === "ipv4" || meant.match(ipaddr.parseCIDR("2000::/3")));
}

export interface FetchDeps {
  readonly resolve: (host: string) => Promise<readonly string[]>;
  readonly get: (url: URL, address: string, signal: AbortSignal) => Promise<Answer>;
}
type Answer = { readonly kind: "redirect"; readonly to: string } | { readonly kind: "refused"; readonly status: number } | { readonly kind: "too_big" } | { readonly kind: "body"; readonly bytes: Uint8Array };

/** The link as it is fetched, or null for anything but plain https. */
export function calendarUrl(raw: string, base?: URL): URL | null {
  const text = raw.trim();
  const https = text.toLowerCase().startsWith("webcal://") ? `https://${text.slice("webcal://".length)}` : text;
  const url = URL.parse(https, base);
  const plain = url?.protocol === "https:" && url.port === "" && url.username === "" && url.password === "";
  return url && plain && https.length <= 2_000 ? url : null;
}

const hostOf = (url: URL): string => (url.hostname.startsWith("[") ? url.hostname.slice(1, -1) : url.hostname);

/** One request to one address that was checked. The name still goes into the certificate check and the Host line. */
export const getFrom = (url: URL, address: string, signal: AbortSignal, port = 443, ca?: string): Promise<Answer> =>
  new Promise((resolve, reject) => {
    const host = hostOf(url);
    const req = request(
      {
        host: address,
        port,
        path: `${url.pathname}${url.search}`,
        // A certificate is checked against the name in the link, never against the address.
        ...(isIP(host) === 0 && { servername: host }),
        headers: { host: url.host, accept: "text/calendar, text/csv, */*;q=0.1", "accept-encoding": "identity", "user-agent": "calendar-import" },
        agent: false,
        signal,
        ca,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const { location } = res.headers;
        const done = (answer: Answer) => {
          resolve(answer);
          req.destroy();
        };
        if (status >= 300 && status < 400 && location) return done({ kind: "redirect", to: location });
        if (status !== 200) return done({ kind: "refused", status });
        const chunks: Uint8Array[] = [];
        let size = 0;
        res.on("data", (chunk: Uint8Array) => {
          size += chunk.length;
          // Counted as it arrives: the size a server announces can be anything.
          if (size > MAX_SOURCE_BYTES) return done({ kind: "too_big" });
          chunks.push(chunk);
        });
        res.on("end", () => done({ kind: "body", bytes: Buffer.concat(chunks) }));
        res.on("error", reject);
        res.on("aborted", () => reject(new Error("cut off")));
      }
    );
    req.on("error", reject);
    req.end();
  });

const live: FetchDeps = {
  resolve: async (host) => (await lookup(host, { all: true })).map((a) => a.address),
  get: getFrom,
};

export async function fetchLink(link: string, deps: FetchDeps = live, timeoutMs = TIMEOUT_MS): Promise<Read<Uint8Array>> {
  const first = calendarUrl(link);
  if (!first) return { ok: false, error: NOT_A_LINK };
  const signal = AbortSignal.timeout(timeoutMs);
  const late = new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(new Error("late")), { once: true }));
  const follow = async (url: URL, hops: number): Promise<Read<Uint8Array>> => {
    const host = hostOf(url);
    const addresses = isIP(host) === 0 ? await deps.resolve(host) : [host];
    // IPv4 first: a server without IPv6 could not reach the other.
    const [address] = [...addresses].sort((a, b) => isIP(a) - isIP(b));
    if (address === undefined || !addresses.every(isPublicAddress)) return { ok: false, error: NOT_PUBLIC };
    const answer = await deps.get(url, address, signal);
    switch (answer.kind) {
      case "body":
        return { ok: true, value: answer.bytes };
      case "too_big":
        return { ok: false, error: TOO_BIG };
      case "refused":
        return { ok: false, error: refusedWith(answer.status) };
      case "redirect": {
        const next = calendarUrl(answer.to, url);
        if (!next) return { ok: false, error: NOT_PUBLIC };
        return hops >= MAX_REDIRECTS ? { ok: false, error: NOT_REACHED } : follow(next, hops + 1);
      }
    }
  };
  // Looking a name up cannot be aborted, so the clock runs beside it.
  return Promise.race([follow(first, 0), late]).catch((): Read<Uint8Array> => ({ ok: false, error: signal.aborted ? TOO_SLOW : NOT_REACHED }));
}
