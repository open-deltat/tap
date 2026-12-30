import { describe, expect, test } from "bun:test";
import { calendarUrl, fetchLink, isPublicAddress, type FetchDeps } from "../fetch-link";

// The link comes from a stranger and is opened from inside our own network.

const PUBLIC = "93.184.216.34";
const calendar = { kind: "body", bytes: new Uint8Array([1]) } as const;

/** An internet where every name has these addresses, and that remembers what was connected to. */
function internet(names: Record<string, readonly string[]>, answers: Record<string, Awaited<ReturnType<FetchDeps["get"]>>> = {}) {
  const connected: string[] = [];
  const deps: FetchDeps = {
    resolve: async (host) => names[host] ?? [],
    get: async (url, address) => {
      connected.push(`${url.host} at ${address}`);
      return answers[url.host] ?? calendar;
    },
  };
  return { deps, connected };
}

describe("what may be opened", () => {
  test.each(["http://a.example/x.ics", "ftp://a.example/x", "file:///etc/passwd", "https://a.example:8443/", "https://user:secret@a.example/", "javascript:alert(1)", "a.example/x.ics", "", `https://a.example/${"x".repeat(2_001)}`])("not %s", (link) => {
    expect(calendarUrl(link)).toBeNull();
  });

  test("webcal is https", () => {
    expect(calendarUrl(" webcal://a.example/x.ics ")?.href).toBe("https://a.example/x.ics");
  });

  test.each([
    "10.0.0.1", "127.0.0.1", "0.0.0.0", "169.254.169.254", "100.64.0.1", "172.16.0.1", "192.168.1.1", "224.0.0.1", "255.255.255.255",
    "::1", "::", "::ffff:127.0.0.1", "::ffff:a00:1", "::127.0.0.1", "fe80::1", "fc00::1", "fd00:ec2::254", "64:ff9b::a00:1", "2002:7f00:1::", "2001:0:7f00:1::", "::7f00:1", "::a00:1", "::ffff:0:7f00:1", "100::1", "nonsense",
  ])("no address inside a network: %s", (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });
});

describe("the connection goes only where it was checked to go", () => {
  test("to the address that was looked up", async () => {
    const { deps, connected } = internet({ "a.example": [PUBLIC] });
    expect((await fetchLink("https://a.example/x.ics", deps)).ok).toBe(true);
    expect(connected).toEqual([`a.example at ${PUBLIC}`]);
  });

  test.each([[["10.0.0.5"]], [[PUBLIC, "127.0.0.1"]], [[]]])("a name with the addresses %j is never connected to", async (addresses) => {
    const { deps, connected } = internet({ "a.example": addresses });
    expect((await fetchLink("https://a.example/x.ics", deps)).ok).toBe(false);
    expect(connected).toEqual([]);
  });

  test.each(["https://127.0.0.1/", "https://2130706433/", "https://0x7f000001/", "https://017700000001/", "https://127.1/", "https://[::1]/", "https://[::ffff:10.0.0.1]/", "https://169.254.169.254/latest/meta-data/"])("%s is an address inside, however it is written", async (link) => {
    const { deps, connected } = internet({});
    expect((await fetchLink(link, deps)).ok).toBe(false);
    expect(connected).toEqual([]);
  });

  test.each(["https://inside.example/", "http://a.example/", "https://169.254.169.254/latest/meta-data/", "//127.0.0.1/", "https://a.example:5433/", "file:///etc/passwd"])("a redirect to %s is not followed", async (to) => {
    const { deps, connected } = internet({ "a.example": [PUBLIC], "inside.example": ["10.0.0.5"] }, { "a.example": { kind: "redirect", to } });
    expect((await fetchLink("https://a.example/x.ics", deps)).ok).toBe(false);
    expect(connected).toEqual([`a.example at ${PUBLIC}`]);
  });

  test("a redirect to another public place is, and a circle ends", async () => {
    const names = { "a.example": [PUBLIC], "b.example": ["8.8.8.8"] };
    const moved = internet(names, { "a.example": { kind: "redirect", to: "https://b.example/y.ics" } });
    expect((await fetchLink("https://a.example/x.ics", moved.deps)).ok).toBe(true);
    const circle = internet(names, { "a.example": { kind: "redirect", to: "/x.ics" } });
    expect((await fetchLink("https://a.example/x.ics", circle.deps)).ok).toBe(false);
    expect(circle.connected.length).toBeLessThan(10);
  });
});

test("a name server that never answers is given up on", async () => {
  const started = performance.now();
  const stuck: FetchDeps = { resolve: () => new Promise(() => {}), get: async () => calendar };
  expect(await fetchLink("https://a.example/x.ics", stuck, 50)).toMatchObject({ ok: false, error: expect.stringContaining("too long") });
  expect(performance.now() - started).toBeLessThan(1_000);
});
