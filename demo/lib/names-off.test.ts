import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The page alone, on a site with an address and a sign-in but without GIVE_NAMES. In a process of its
// own, because the stores of the site open when they are first read and stay as they are.

const page = join(import.meta.dir, "../app/at/[name]/bookings/page.tsx");
const read = `const { default: Page } = await import(${JSON.stringify(page)});
console.log(await Page({ params: Promise.resolve({ name: "club" }) }).then(() => "shown", (e) => e.digest ?? String(e)));
process.exit(0);`;

test("while names are not given out, the bookings under a name are no page either", () => {
  const { PATH = "", HOME = "" } = process.env;
  const site = { PUBLIC_BASE_URL: "https://site.test", AUTH_ISSUER: "https://id.site.test", AUTH_CLIENT_ID: "x", AUTH_JWKS_URL: "https://id.site.test/jwks" };
  const run = (more: Record<string, string>) =>
    Bun.spawnSync(["bun", "-e", read], { cwd: mkdtempSync(join(tmpdir(), "names-off-")), env: { PATH, HOME, ...site, ...more } }).stdout.toString().trim().split("\n").at(-1);
  expect(run({})).toBe("NEXT_HTTP_ERROR_FALLBACK;404");
  // With names it gets as far as asking who is there, which needs a request.
  expect(run({ GIVE_NAMES: "1" })).not.toBe("NEXT_HTTP_ERROR_FALLBACK;404");
});
