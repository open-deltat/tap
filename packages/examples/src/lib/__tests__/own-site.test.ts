import { describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dataFiles, unreadableFiles } from "../data-files";
import { DELTAT_PAGES, notOnOwnSite } from "../own-site";

const APP = join(import.meta.dir, "../../../../../demo/app");
/** What a site somebody runs themselves serves. A new page has to be put here or in DELTAT_PAGES. */
const EVERY_SITE = [".well-known", "actions", "api", "auth", "b", "calendar", "callback", "claim", "dashboard", "mcp", "robots", "search", "sign-in", "welcome"];

describe("a site somebody runs themselves", () => {
  test("every page of the app is either ours or everybody's", () => {
    const pages = readdirSync(APP, { withFileTypes: true })
      .filter((entry) => !entry.name.startsWith("__") && !["layout.tsx", "page.tsx", "globals.css", "icon.png", "apple-icon.png"].includes(entry.name))
      .map((entry) => entry.name.replace(/\.tsx?$/, ""));
    const ours: string[] = DELTAT_PAGES.map((page) => page.replace(/\.xml$/, ""));
    expect(pages.filter((page) => !ours.includes(page) && !EVERY_SITE.includes(page))).toEqual([]);
  });

  test("leaves out what is ours, below the first part too", () => {
    expect(["/docs", "/docs/sdk/self-host", "/impressum", "/sitemap.xml"].every(notOnOwnSite)).toBe(true);
    expect(["/", "/b/docs", "/search", "/mcp", "/documents"].some(notOnOwnSite)).toBe(false);
  });
});

test("a file of ours that cannot be read is named; one that is missing or not ours is no reason to stop", () => {
  const dir = mkdtempSync(join(tmpdir(), "data-files-"));
  const at = (name: string) => join(dir, name);
  writeFileSync(at("accounts.json"), "{}");
  writeFileSync(at("cut.json"), '{"records":[');
  writeFileSync(at("somebody's notes.json"), "not json");
  const paths = dataFiles({ ACCOUNTS_PATH: at("accounts.json"), PUBLIC_BOOKABLES_PATH: ` ${at("cut.json")} `, SIGN_INS_PATH: at("none.json") });
  expect(unreadableFiles(paths)).toEqual([at("cut.json")]);
  expect(dataFiles({})).toEqual(expect.arrayContaining(["./data/public-bookables.json", "./data/imports.json"]));
});
