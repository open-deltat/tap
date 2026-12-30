import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openAccounts, readWelcome } from "@open-deltat/examples/lib/accounts";
import { dataSettings } from "@open-deltat/examples/lib/data-files";
import { openBookableRegistry } from "@open-deltat/examples/lib/public-bookables";

// What an operator runs in the container while the site runs: another process on the same database.
// The site is this test, which has the database open and goes on writing to it.

const [OLD, NEW] = ["https://old.example.org", "https://new.example.org"];
const SECRET = "s".repeat(40);

function setup() {
  const folder = mkdtempSync(join(tmpdir(), "operator-"));
  const env = Object.fromEntries(dataSettings.map((setting) => [setting, join(folder, `${setting}.json`)]));
  const at = (name: string) => join(folder, name);
  const run = async (script: string, ...args: string[]) => {
    const running = Bun.spawn([process.execPath, "run", join(import.meta.dir, "../scripts", script), ...args], {
      cwd: folder,
      env: { PATH: process.env.PATH, PUBLIC_BASE_URL: "https://site.example.org", SESSION_SECRET: SECRET,...env },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err, code] = await Promise.all([new Response(running.stdout).text(), new Response(running.stderr).text(), running.exited]);
    return { out, err, code };
  };
  return { at, run };
}

test("people are linked to their old calendars while the site runs", async () => {
  const { at, run } = setup();
  const registry = openBookableRegistry(at("PUBLIC_BOOKABLES_PATH.json"));
  const calendar = (id: string, owner: string) => registry.register({ id, name: id, slotMinutes: 60, timezone: "UTC", owner });
  calendar("c1", `${OLD}#ada`);
  calendar("c2", `${NEW}#ben`);
  const user = (sub: string, email: string) => ({ sub, email, emailVerified: true });
  writeFileSync(at("old.json"), JSON.stringify([user("ada", "ada@example.org"), user("ben-old", "ben@example.org")]));
  writeFileSync(at("new.json"), JSON.stringify([user("ada-new", "ada@example.org"), user("ben", "ben@example.org")]));
  const relink = (...more: string[]) => run("relink-identities.ts", "--old-issuer", OLD, "--new-issuer", NEW, "--old-users", at("old.json"), "--new-users", at("new.json"), ...more);

  const dry = await relink();
  expect([dry.code, dry.err]).toEqual([0, ""]);
  expect(dry.out).toContain(`LINKED ada@example.org: ${NEW}#ada-new -> ${OLD}#ada (1 calendars)`);
  // The new Ben has a calendar already, which a link would hide.
  expect(dry.out).toContain("REFUSED ben@example.org");
  expect(existsSync(at("IDENTITY_LINKS_PATH.json"))).toBe(false);

  const [applied] = await Promise.all([relink("--apply"), Bun.sleep(50).then(() => calendar("c3", `${OLD}#ada`))]);
  expect([applied.code, applied.err]).toEqual([0, ""]);
  expect(JSON.parse(readFileSync(at("IDENTITY_LINKS_PATH.json"), "utf-8")).links).toMatchObject([{ identity: `${NEW}#ada-new`, principal: `${OLD}#ada` }]);
  expect(registry.listOwned(`${OLD}#ada`)).toHaveLength(2);
}, 30_000);

test("a link to set a password is made while the site runs, and for the first person before there is any database", async () => {
  const { at, run } = setup();
  const first = await run("welcome-link.ts", "ada@example.org", "--owner");
  expect([first.code, first.err]).toEqual([0, ""]);
  expect(first.out).toStartWith("https://site.example.org/welcome/");
  expect(existsSync(at("tap.sqlite"))).toBe(false);

  const accounts = openAccounts(at("ACCOUNTS_PATH.json"));
  await accounts.welcome({ email: "ada@example.org", owner: true }, { name: "Ada", password: "a long enough one" });
  const again = await run("welcome-link.ts", "ada@example.org", "--owner");
  expect(again.code).toBe(0);
  // It works only for the password that Ada has now, and the script knows that one from the database.
  const token = again.out.trim().split("/").at(-1) ?? "";
  expect(readWelcome(token, { accounts, secret: SECRET, now: Date.now() })).toEqual({ email: "ada@example.org", owner: true });
}, 30_000);
