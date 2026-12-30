import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { farId, readFarId } from "../far-id";
import { NAME_IS_LENT, nameOfHost, nameProblem } from "../name-rules";
import { DELTAT_PAGES } from "../own-site";

const app = join(import.meta.dir, "../../../../../demo/app");
/** The first part of every address the site answers. */
const firstParts = readdirSync(app)
  .filter((entry) => statSync(join(app, entry)).isDirectory() && !entry.startsWith("_") && !entry.startsWith("("))
  .concat(DELTAT_PAGES.map((page) => page.split(".")[0] ?? page));

describe("what can be a name", () => {
  test("lower case letters, digits and single hyphens inside", () => {
    for (const name of ["club", "tennis-club-22", "a1b", "x".repeat(30)]) expect(nameProblem(name)).toBeNull();
  });

  test("nothing that could be read as another name, or as a part of an address", () => {
    const bad = ["", "ab", "x".repeat(31), "Club", "-club", "club-", "xn--clb-hoa", "a--b", "clüb", "сlub", "club.x", "club/x", "club x", "club\n", "club~x", "%63lub", "__proto__", "ﬁt"];
    for (const name of bad) expect(nameProblem(name)).not.toBeNull();
  });

  test("no name that people take for the site itself, and none of the site's own addresses", () => {
    for (const name of ["www", "api", "mail", "admin", "docs", "support", "localhost"]) expect(nameProblem(name)).toContain("reserved");
    expect(firstParts.length).toBeGreaterThan(10);
    // Those shorter than a name can be, like /b, are out already.
    expect(firstParts.filter((part) => nameProblem(part) === null)).toEqual([]);
  });
});

describe("a name that sounds like us, or like a part of any site", () => {
  test("is reserved, with or without a hyphen", () => {
    const ours = ["deltat", "delt", "delt-at", "delta-t", "deltat-support", "my-deltat", "the-delt-at-team", "kardashev"];
    const workings = ["email", "e-mail", "noreply", "no-reply", "password", "reset-password", "checkout", "sso", "oauth", "log-in", "sign-up", "unsubscribe", "refund", "cookies"];
    for (const name of [...ours, ...workings]) expect({ name, problem: nameProblem(name) }).toEqual({ name, problem: "This name is reserved. Choose another." });
  });

  test("also with letters that look like others", () => {
    for (const name of ["rnitts", "adrnin", "adm1n", "he1p", "l0gin", "log1n", "vvww", "supp0rt", "de1tat", "de1t-at", "deltat-supp0rt", "5upport", "passw0rd"]) expect({ name, free: nameProblem(name) === null }).toEqual({ name, free: false });
  });

  test("and ordinary names stay free", () => {
    const free = ["club", "tennis-club-22", "delta", "delta-tennis", "delta-yoga", "hotel-adler", "team-berlin", "salon-1", "studio-54", "mall", "barn", "corner", "court-10", "praxis-dr-horn", "help-desk-cafe", "mailand", "10er"];
    expect(free.filter((name) => nameProblem(name) !== null)).toEqual([]);
  });
});

describe("the name in a host", () => {
  test("is what stands right in front of the site's own", () => {
    expect(nameOfHost("club.delt.at", "delt.at")).toBe("club");
    expect(nameOfHost("CLUB.delt.at:443", "delt.at")).toBe("club");
  });

  test("and is none for the site, another site, two levels or a reserved word", () => {
    for (const host of [null, "", "delt.at", "clubdelt.at", "club.delt.at.evil.example", "a.club.delt.at", "www.delt.at", "xn--p1ai.delt.at"]) expect(nameOfHost(host, "delt.at")).toBeNull();
  });
});

describe("the id of a calendar on somebody's server", () => {
  const id = "01KDQ0000000000000000000AB";

  test("carries the name of the server and comes apart again", () => {
    expect(readFarId(farId("club", id))).toEqual({ name: "club", id });
  });

  test("is never mistaken for one of this site's own, or for anything else", () => {
    for (const text of [id, "", "~", `club~`, `~${id}`, `www~${id}`, `club~${id}~x`, `club~${id.toLowerCase()}`, `club~../../b`]) expect(readFarId(text)).toBeNull();
  });
});

test("whoever chooses a name in the shell reads the same as everywhere else", () => {
  const script = readFileSync(join(import.meta.dir, "../../../../../self-host/name.sh"), "utf-8");
  expect(script).toContain(NAME_IS_LENT);
});
