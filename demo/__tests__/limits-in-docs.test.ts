import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { COUNTS, siteLimits } from "@open-deltat/examples/lib/site-limits";

test("the page for people who run their own site has every limit with its number", () => {
  const page = readFileSync(join(import.meta.dir, "../app/docs/_content/self-host.md"), "utf8");
  const rows = page.split("\n").flatMap((line) => {
    const [, setting, , usual] = line.split("|").map((cell) => cell.trim());
    return setting?.startsWith("`LIMIT_") ? [[setting.replaceAll("`", ""), usual] as const] : [];
  });
  const limits = [...Object.values(COUNTS).map(({ setting, usual }) => [setting, String(usual)] as const), ["LIMIT_SLOT_MINUTES", siteLimits({}).slotMinutes.join(",")] as const];
  expect(Object.fromEntries(rows)).toEqual(Object.fromEntries(limits));
  expect(rows).toHaveLength(limits.length);
});
