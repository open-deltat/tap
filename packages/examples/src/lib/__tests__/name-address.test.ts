import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { nameAddress, namesHost, routeName } from "../name-address";

const before = { ...process.env };
const set = (base: string, on: boolean, gives = true) => Object.assign(process.env, { PUBLIC_BASE_URL: base, NAME_SUBDOMAINS: on ? "1" : "", GIVE_NAMES: gives ? "1" : "" });
beforeEach(() => set("https://delt.at", true));
afterEach(() => Object.assign(process.env, { PUBLIC_BASE_URL: before.PUBLIC_BASE_URL ?? "", NAME_SUBDOMAINS: before.NAME_SUBDOMAINS ?? "", GIVE_NAMES: before.GIVE_NAMES ?? "" }));

const ID = "01KDQ0000000000000000000AB";

describe("the address of a name", () => {
  test("is a path until the setting says that subdomains lead here", () => {
    expect(nameAddress("club")).toBe("https://club.delt.at");
    set("https://delt.at", false);
    expect(nameAddress("club")).toBe("https://delt.at/at/club");
    set("http://deltat.localhost:6100", true);
    expect(nameAddress("club")).toBe("http://club.deltat.localhost:6100");
  });
});

describe("a request to club.delt.at", () => {
  const at = (path: string, host = "club.delt.at") => routeName(host, path);

  test("shows the pages of the name, under short addresses", () => {
    expect(at("/")).toEqual({ kind: "show", path: "/at/club" });
    expect(at(`/b/${ID}`)).toEqual({ kind: "show", path: `/at/club/b/${ID}` });
    expect(at("/bookings")).toEqual({ kind: "show", path: "/at/club/bookings" });
    expect(at(`/at/club/b/${ID}`)).toEqual({ kind: "go", to: `https://club.delt.at/b/${ID}` });
    expect(at("/at/club")).toEqual({ kind: "go", to: "https://club.delt.at" });
  });

  test("shows nothing else of delt.at, and never another name's pages", () => {
    for (const path of ["/dashboard", "/auth/login", "/callback", "/mcp", "/api/other", `/b/${ID}/payment/x`, "/at/other", "/search"]) expect(at(path)).toEqual({ kind: "go", to: `https://delt.at${path}` });
  });

  test("still gets what a page needs to work", () => {
    for (const path of ["/_next/static/x.js", "/api/holds/release", "/icon.png", "/robots.txt"]) expect(at(path)).toEqual({ kind: "pass" });
  });

  test("on a host that is no name goes to delt.at, so the site has one address", () => {
    expect(at("/docs", "a--b.delt.at")).toEqual({ kind: "go", to: "https://delt.at/docs" });
    expect(at("/docs", "a.club.delt.at")).toEqual({ kind: "go", to: "https://delt.at/docs" });
  });

  test("a path that looks like another host stays a path of ours", () => {
    expect(at("//evil.example/x")).toEqual({ kind: "go", to: "https://delt.at//evil.example/x" });
  });
});

test("while names are not given out, the setting for subdomains does nothing, the sign-in cookies included", () => {
  set("https://delt.at", true, false);
  expect(namesHost()).toBeNull();
  expect(nameAddress("club")).toBe("https://delt.at/at/club");
  expect(routeName("club.delt.at", "/")).toEqual({ kind: "pass" });
  expect(routeName("delt.at", "/at/club")).toEqual({ kind: "pass" });
});

describe("a request to delt.at", () => {
  test("for the page of a name goes to its own address, once it has one", () => {
    expect(routeName("delt.at", `/at/club/b/${ID}`)).toEqual({ kind: "go", to: `https://club.delt.at/b/${ID}` });
    set("https://delt.at", false);
    expect(routeName("delt.at", `/at/club/b/${ID}`)).toEqual({ kind: "pass" });
    expect(routeName("club.delt.at", "/")).toEqual({ kind: "pass" });
  });

  test("for anything else, or a word that is no name, is none of this", () => {
    for (const path of ["/", "/b/x", "/at", "/at/www", "/at/..%2f", "/atlas"]) expect(routeName("delt.at", path)).toEqual({ kind: "pass" });
    expect(routeName(null, "/at/club")).toEqual({ kind: "go", to: "https://club.delt.at" });
  });
});
