import { describe, expect, test } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bookerEmail } from "../packages/examples/src/lib/bookable-service";

// self-host/setup.sh, with a docker that only answers. What somebody types wrong, or what their server
// lacks, has to be said before the site is built, because building takes minutes.

const GOOD = { address: "https://book.example.org", name: "Tennis Club", email: "ada@example.org" };

/** `docker` as setup.sh asks it. Whatever it was asked is in asked.txt. */
const FAKE_DOCKER = `#!/bin/sh
echo "$*" >>"$FAKE/asked.txt"
case "$*" in
  "info --format {{.MemTotal}}") echo "$FAKE_MEMORY" ;;
  "ps -a "*) [ -z "$FAKE_SITE" ] || echo "$FAKE_SITE" ;;
  "run --rm -p $FAKE_TAKEN "*) echo "port is already allocated" >&2; exit 125 ;;
esac
`;

function setup(answers: Partial<typeof GOOD> = {}, computer: { memoryMb?: number; site?: string; taken?: string; already?: boolean; flags?: string[] } = {}) {
  const root = mkdtempSync(join(tmpdir(), "setup-"));
  const folder = join(root, "self-host");
  cpSync(join(import.meta.dir, "..", "self-host"), folder, { recursive: true, filter: (from) => !from.endsWith("/data") && !from.endsWith("/.env") });
  if (computer.already) writeFileSync(join(folder, ".env"), "");
  mkdirSync(join(root, "bin"));
  writeFileSync(join(root, "bin", "docker"), FAKE_DOCKER);
  chmodSync(join(root, "bin", "docker"), 0o755);
  const { address, name, email } = { ...GOOD, ...answers };
  const ran = Bun.spawnSync([join(folder, "setup.sh"), "--address", address, "--name", name, "--email", email, ...(computer.flags ?? [])], {
    env: {
      PATH: `${join(root, "bin")}:${process.env.PATH}`,
      LANG: "en_US.UTF-8",
      FAKE: root,
      FAKE_MEMORY: String((computer.memoryMb ?? 4096) * 1048576),
      FAKE_SITE: computer.site === "here" ? folder : (computer.site ?? ""),
      FAKE_TAKEN: computer.taken ?? "none",
    },
  });
  const asked = readFileSync(join(root, "asked.txt"), "utf8");
  return { ok: ran.exitCode === 0, said: ran.stderr.toString(), built: asked.includes("--build"), settings: existsSync(join(folder, ".env")) };
}

const refused = { ok: false, built: false, settings: false };

test("with good answers it builds, and writes the settings", () => {
  expect(setup()).toMatchObject({ ok: true, built: true, settings: true });
  expect(setup({ address: "http://localhost:3000" })).toMatchObject({ ok: true, built: true });
  expect(setup({ name: "Müllers Tennis", address: "https://xn--mller-kva.example/" })).toMatchObject({ ok: true, built: true });
});

describe("what somebody typed", () => {
  test.each([
    "https://.example.org",
    "https://a..b",
    "https://example.org.",
    "https://-a.example.org",
    "https://a-.example.org",
    "https://192.0.2.7",
    "https://10.0.0.1/",
    "https://Book.example.org",
    "https://bücher.example.org",
    "https://book.example.org/tennis",
    "https://book.example.org:8443",
    "https://localhost",
    "http://book.example.org",
    "",
  ])("the address %p is refused", (address) => {
    expect(setup({ address })).toMatchObject(refused);
  });

  test.each(["", " ", "   ", "\t", "\u00a0", " \u00a0 ", "Tennis\nClub"])("the name %p is refused", (name) => {
    expect(setup({ name })).toMatchObject(refused);
  });

  test.each([
    "ada@example.org",
    "ada+site@mail.example.org",
    "müller@example.org",
    "ada",
    "ada@example",
    "@example.org",
    "ada@.example.org",
    "ada@example.org.",
    "ada@home@example.org",
    "ada <ada@example.org>",
    "a da@example.org",
    "ada@exam ple.org",
    `${"a".repeat(250)}@example.org`,
  ])("the email %p is taken exactly when the site takes it", (email) => {
    expect(setup({ email }).built).toBe(bookerEmail(email).ok);
  });
});

describe("what the computer is like", () => {
  test("too little memory is said, with what to do", () => {
    const { said, ...result } = setup({}, { memoryMb: 960 });
    expect(result).toMatchObject(refused);
    expect(said).toContain("Building the site takes 2 GB of memory, and Docker has 960 MB here.");
    expect(setup({}, { memoryMb: 1900 })).toMatchObject({ ok: true });
  });

  test("a site from another folder is not replaced", () => {
    const { said, ...result } = setup({}, { site: "/srv/first/self-host" });
    expect(result).toMatchObject(refused);
    expect(said).toContain("/srv/first/self-host");
  });

  test("containers from this same folder are no reason to stop", () => {
    expect(setup({}, { site: "here" })).toMatchObject({ ok: true, built: true });
  });

  test("a port that is taken is named, and nothing is left behind", () => {
    const { said, ...result } = setup({}, { taken: "80:80" });
    expect(result).toMatchObject(refused);
    expect(said).toContain("port 80");
    expect(said).toContain("port is already allocated");
    // With their own https server only port 3000 is ours.
    expect(setup({}, { taken: "80:80", flags: ["--own-https"] })).toMatchObject({ ok: true });
    expect(setup({ address: "http://localhost:3000" }, { taken: "127.0.0.1:3000:3000" })).toMatchObject(refused);
  });

  test("a site that is here already is not touched, and the way to the owner's link is said", () => {
    const { said, ok, built } = setup({}, { already: true });
    expect({ ok, built }).toEqual({ ok: false, built: false });
    expect(said).toContain("scripts/welcome-link.ts you@example.org --owner");
  });
});
