import { lookup } from "node:dns/promises";
import https from "node:https";
import { BlockList, isIP, isIPv6 } from "node:net";

// Reading an address somebody else chose. The server that does this stands inside our own network, so
// an address must never lead back into it: not by naming it, not by a name that resolves to it, not
// by a redirect, and not by a name that answers differently the second time. So the name is resolved
// here, every address it has must be public, and the connection goes to one that was checked.

const MAX_REDIRECTS = 3;
const HTTPS_PORT = 443;

const NOT_PUBLIC_V4: readonly (readonly [string, number])[] = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
];
/** Inside 2000::/3, the only part of IPv6 handed out to the public: tunnels and documentation, which can carry any IPv4 address. */
const NOT_PUBLIC_V6: readonly (readonly [string, number])[] = [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
];

const privateV4 = new BlockList();
NOT_PUBLIC_V4.forEach(([net, bits]) => privateV4.addSubnet(net, bits, "ipv4"));
const specialV6 = new BlockList();
NOT_PUBLIC_V6.forEach(([net, bits]) => specialV6.addSubnet(net, bits, "ipv6"));
const publicV6 = new BlockList();
publicV6.addSubnet("2000::", 3, "ipv6");

export function isPublicAddress(ip: string): boolean {
  if (isIPv6(ip)) return publicV6.check(ip, "ipv6") && !specialV6.check(ip, "ipv6");
  return isIP(ip) === 4 && !privateV4.check(ip, "ipv4");
}

/** The address as a URL this server may ask, or null. A name, https, the usual port, no password in it. */
export function askable(raw: string): URL | null {
  if (!URL.canParse(raw)) return null;
  const url = new URL(raw);
  const host = url.hostname;
  // URL has already turned 2130706433, 0x7f.1 and the like into 127.0.0.1.
  const named = host.includes(".") && !host.startsWith("[") && isIP(host) === 0 && !host.endsWith(".");
  return url.protocol === "https:" && url.port === "" && !url.username && !url.password && named ? url : null;
}

/** webcal: is what calendar links often begin with. It means https. */
const WEBCAL = "webcal:";
export const withoutWebcal = (address: string): string => (address.toLowerCase().startsWith(WEBCAL) ? `https:${address.slice(WEBCAL.length)}` : address);

export type Fetched =
  | { readonly ok: true; readonly url: URL; readonly body: Uint8Array }
  | { readonly ok: false; readonly why: "address" | "slow" | "big" | "down" }
  /** Another status than 200, or 200 and packed though nobody asked for that. */
  | { readonly ok: false; readonly why: "status"; readonly status: number };

export type PublicFetch = (address: string, limits: { readonly maxBytes: number; readonly ms: number }) => Promise<Fetched>;

/** What a test puts in the place of the real network. Nothing in the product sets it. */
export interface Network {
  readonly resolve: (host: string) => Promise<readonly string[]>;
  readonly allowed: (ip: string) => boolean;
  readonly port: number;
  readonly ca?: string;
}

const internet: Network = {
  resolve: async (host) => (await lookup(host, { all: true })).map((a) => a.address),
  allowed: isPublicAddress,
  port: HTTPS_PORT,
};

type Hop = Fetched | { readonly ok: "moved"; readonly to: string };

function ask(url: URL, ip: string, network: Network, maxBytes: number, signal: AbortSignal): Promise<Hop> {
  return new Promise((resolve) => {
    const req = https.request(
      {
        host: url.hostname,
        port: network.port,
        path: `${url.pathname}${url.search}`,
        ca: network.ca,
        // Its own connection: a shared one could be reused for an address nobody checked.
        agent: false,
        // The name stays, for the certificate; the address is the one that was checked.
        lookup: (_host, options, done) => {
          const family = isIPv6(ip) ? 6 : 4;
          if (options.all) done(null, [{ address: ip, family }]);
          else done(null, ip, family);
        },
        // identity: a small answer must not unpack into a huge one.
        headers: { "accept-encoding": "identity", "user-agent": "deltat (reads public listings and calendars)" },
        signal,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const give = (hop: Hop) => {
          resolve(hop);
          res.destroy();
        };
        const { location } = res.headers;
        if (status >= 300 && status < 400 && location) return give({ ok: "moved", to: location });
        if (status !== 200 || (res.headers["content-encoding"] ?? "identity") !== "identity") return give({ ok: false, why: "status", status });
        const chunks: Buffer[] = [];
        const read = { bytes: 0 };
        res.on("data", (chunk: Buffer) => {
          read.bytes += chunk.length;
          if (read.bytes > maxBytes) return give({ ok: false, why: "big" });
          chunks.push(chunk);
        });
        const cutOff = () => resolve({ ok: false, why: signal.aborted ? "slow" : "down" });
        // Half a calendar looks like a whole one with fewer bookings.
        res.on("aborted", cutOff);
        res.on("error", cutOff);
        res.on("end", () => resolve({ ok: true, url, body: Buffer.concat(chunks) }));
      }
    );
    req.on("error", () => resolve({ ok: false, why: signal.aborted ? "slow" : "down" }));
    req.end();
  });
}

export function createPublicFetch(network: Network = internet): PublicFetch {
  return async (address, { maxBytes, ms }) => {
    // One clock for everything, redirects and the name lookup included.
    const signal = AbortSignal.timeout(ms);
    const tooSlow = new Promise<{ ok: false; why: "slow" }>((resolve) => signal.addEventListener("abort", () => resolve({ ok: false, why: "slow" })));
    const follow = async (raw: string, left: number): Promise<Fetched> => {
      const url = askable(withoutWebcal(raw));
      if (!url) return { ok: false, why: "address" };
      const ips = await network.resolve(url.hostname).catch(() => []);
      // IPv4 first: a server without IPv6 could not reach the other.
      const [ip] = [...ips].sort((a, b) => isIP(a) - isIP(b));
      if (!ip) return { ok: false, why: "down" };
      if (!ips.every(network.allowed)) return { ok: false, why: "address" };
      const hop = await ask(url, ip, network, maxBytes, signal);
      if (hop.ok !== "moved") return hop;
      if (left === 0 || !URL.canParse(hop.to, url.href)) return { ok: false, why: "address" };
      return follow(new URL(hop.to, url).href, left - 1);
    };
    return Promise.race([follow(address, MAX_REDIRECTS), tooSlow]);
  };
}
