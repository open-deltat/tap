import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import https from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askable, createPublicFetch, isPublicAddress } from "../public-fetch";

const LIMITS = { maxBytes: 10_000, ms: 1_500 };

describe("which addresses are public", () => {
  test.each([
    "0.0.0.0", "10.1.2.3", "100.64.0.1", "127.0.0.1", "127.255.255.255", "169.254.169.254", "172.16.0.1", "172.31.255.255", "192.168.1.1", "192.0.0.8", "198.18.0.1", "224.0.0.1", "255.255.255.255",
    "::", "::1", "::127.0.0.1", "::7f00:1", "::a00:1", "::ffff:127.0.0.1", "::ffff:a00:1", "::ffff:0:7f00:1", "::ffff:8.8.8.8", "100::1", "fd00:ec2::254", "2001:0:7f00:1::", "fe80::1", "fc00::1", "fd12::1", "ff02::1", "64:ff9b::7f00:1", "2002:7f00:1::", "2001::1", "2001:db8::1", "not an address", "",
  ])("%s is not", (ip) => expect(isPublicAddress(ip)).toBe(false));
  test.each(["1.1.1.1", "8.8.8.8", "172.32.0.1", "100.128.0.1", "2606:4700:4700::1111", "2a01:4f8::1"])("%s is", (ip) => expect(isPublicAddress(ip)).toBe(true));
});

test.each([
  "http://club.example/", "https://club.example:8443/", "https://user:pw@club.example/", "https://127.0.0.1/", "https://2130706433/", "https://0x7f.1/", "https://017700000001/", "https://127.1/", "https://169.254.169.254/latest/meta-data/", "https://[::1]/", "https://[::ffff:10.0.0.1]/", "https://localhost/", "webcal://club.example/", "javascript:alert(1)", "club.example/", "https://club.example./", "ftp://club.example/", "file:///etc/passwd", "",
])("%j is not asked", (address) => expect(askable(address)).toBeNull());

describe("over real TLS, on names this test makes up", () => {
  const dir = mkdtempSync(join(tmpdir(), "public-fetch-"));
  const seen: string[] = [];
  const held = new Set<NodeJS.Timeout>();
  const pages: Record<string, (req: IncomingMessage, res: ServerResponse) => void> = {
    "/": (_req, res) => res.end("hello"),
    // Windows-1252, as some old calendars are: read as UTF-8 here, the ü would be lost.
    "/old.ics": (_req, res) => res.end(Buffer.from([0x4d, 0xfc, 0x6c])),
    "/webcal": (_req, res) => res.writeHead(302, { location: "webcal://other.test/" }).end(),
    "/half": (_req, res) => {
      res.setHeader("content-length", "1000");
      res.write("BEGIN:VCALENDAR");
      setTimeout(() => res.destroy(), 50);
    },
    "/half-chunked": (_req, res) => {
      res.write("BEGIN:VCALENDAR");
      setTimeout(() => res.destroy(), 50);
    },
    "/other-port": (_req, res) => res.writeHead(302, { location: "https://club.test:5433/" }).end(),
    "/plain": (_req, res) => res.writeHead(302, { location: "http://club.test/" }).end(),
    "/file": (_req, res) => res.writeHead(302, { location: "file:///etc/passwd" }).end(),
    "/down": (_req, res) => res.writeHead(503).end("later"),
    "/big": (_req, res) => res.end("x".repeat(20_000)),
    "/endless": (_req, res) => {
      const timer = setInterval(() => res.write("x".repeat(1_000)), 5);
      held.add(timer);
      res.on("close", () => clearInterval(timer));
    },
    "/drip": (_req, res) => {
      const timer = setInterval(() => res.write("x"), 100);
      held.add(timer);
      res.on("close", () => clearInterval(timer));
    },
    "/silent": () => {},
    "/packed": (_req, res) => {
      res.setHeader("content-encoding", "gzip");
      res.end("not really");
    },
    "/loop": (_req, res) => res.writeHead(302, { location: "/loop" }).end(),
    "/inside": (_req, res) => res.writeHead(302, { location: "https://inside.test/secret" }).end(),
    "/metadata": (_req, res) => res.writeHead(302, { location: "http://169.254.169.254/latest/" }).end(),
    "/other": (_req, res) => res.writeHead(301, { location: "https://other.test/" }).end(),
    "/gone": (_req, res) => res.writeHead(404).end("no"),
  };
  const names: Record<string, string[]> = { "club.test": ["127.0.0.1"], "other.test": ["127.0.0.1"], "inside.test": ["10.0.0.5"], "both.test": ["127.0.0.1", "10.0.0.5"], "wrong.test": ["127.0.0.1"] };
  const real: { server: https.Server | null; port: number; ca: string } = { server: null, port: 0, ca: "" };

  beforeAll(async () => {
    const [key, cert] = [join(dir, "key.pem"), join(dir, "cert.pem")];
    Bun.spawnSync(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "2", "-subj", "/CN=club.test", "-addext", "subjectAltName=DNS:club.test,DNS:other.test,DNS:both.test,DNS:inside.test"]);
    real.ca = readFileSync(cert, "utf-8");
    const server = https.createServer({ key: readFileSync(key), cert: real.ca }, (req, res) => {
      seen.push(`${req.headers.host} ${req.url}`);
      (pages[req.url ?? ""] ?? pages["/gone"])?.(req, res);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    real.server = server;
    real.port = typeof address === "object" && address ? address.port : 0;
  });
  afterAll(() => {
    held.forEach(clearInterval);
    real.server?.closeAllConnections();
    real.server?.close();
    rmSync(dir, { recursive: true, force: true });
  });
  // Here 127.0.0.1 plays the public internet, and 10.0.0.5 our own network.
  const get = (address: string, resolve = async (host: string) => names[host] ?? []) =>
    createPublicFetch({ resolve, allowed: (ip) => ip === "127.0.0.1", port: real.port, ca: real.ca })(address, LIMITS);

  test("reads a page, and follows a redirect to another public name", async () => {
    const got = await get("https://club.test/");
    expect(got.ok && new TextDecoder().decode(got.body)).toBe("hello");
    const moved = await get("https://club.test/other");
    expect(moved.ok && moved.url.href).toBe("https://other.test/");
  });

  test("hands the bytes over as they came", async () => {
    const got = await get("https://club.test/old.ics");
    expect(got.ok && [...got.body]).toEqual([0x4d, 0xfc, 0x6c]);
  });

  test("webcal is https, in the address and in a redirect, and no way around a rule", async () => {
    for (const address of ["webcal://club.test/", "WEBCAL://club.test/", "https://club.test/webcal"]) expect(await get(address)).toMatchObject({ ok: true });
    for (const address of ["webcal://inside.test/", "webcal://club.test:8443/", "webcal://127.0.0.1/"]) expect(await get(address)).toEqual({ ok: false, why: "address" });
  });

  test("of a name with both, the IPv4 address is asked", async () => {
    const both = createPublicFetch({ resolve: async () => ["::1", "127.0.0.1"], allowed: () => true, port: real.port, ca: real.ca });
    expect(await both("https://club.test/", LIMITS)).toMatchObject({ ok: true });
  });

  test.each([
    ["a name inside our network", "https://inside.test/", "address"],
    ["a name with one address inside and one outside", "https://both.test/", "address"],
    ["a redirect into our network", "https://club.test/inside", "address"],
    ["a redirect to a cloud's metadata", "https://club.test/metadata", "address"],
    ["redirects without end", "https://club.test/loop", "address"],
    ["a certificate for another name", "https://wrong.test/", "down"],
    ["a name nobody has", "https://none.test/", "down"],
    ["too much", "https://club.test/big", "big"],
    ["an answer that never ends", "https://club.test/endless", "big"],
    ["a byte at a time", "https://club.test/drip", "slow"],
    ["no answer", "https://club.test/silent", "slow"],
    ["a redirect to another port", "https://club.test/other-port", "address"],
    ["a redirect to plain http", "https://club.test/plain", "address"],
    ["a redirect to a file", "https://club.test/file", "address"],
    ["half an answer, though its length was said", "https://club.test/half", "down"],
    ["half an answer in pieces", "https://club.test/half-chunked", "down"],
  ] as const)("refuses %s", async (_name, address, why) => {
    const before = seen.length;
    expect(await get(address)).toEqual({ ok: false, why });
    expect(seen.slice(before).some((line) => line.startsWith("inside.test"))).toBe(false);
  }, 5_000);

  test.each([
    ["a packed answer nobody asked for", "https://club.test/packed", 200],
    ["an error page", "https://club.test/gone", 404],
    ["a server that is not well", "https://club.test/down", 503],
  ] as const)("refuses %s, and says which status it had", async (_name, address, status) => {
    expect(await get(address)).toEqual({ ok: false, why: "status", status });
  });

  test("a name that answers differently the second time is asked once, and the checked answer is the one used", async () => {
    const answers = [["127.0.0.1"], ["10.0.0.5"]];
    const asked: string[] = [];
    const got = await get("https://club.test/", async (host) => {
      asked.push(host);
      return answers.shift() ?? [];
    });
    expect(got.ok).toBe(true);
    expect(asked).toEqual(["club.test"]);
  });

  test("a name server that never answers does not hang it", async () => {
    expect(await get("https://club.test/", () => new Promise<string[]>(() => {}))).toEqual({ ok: false, why: "slow" });
  }, 5_000);
});
