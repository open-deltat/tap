import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dataSettings } from "@open-deltat/examples/lib/data-files";

// The real server.ts, started with a setting that is wrong. It has to stop with a sentence that says
// so, before it answers anybody.
test("a typing mistake in NETWORK_SERVERS stops the start and is named", async () => {
  const data = mkdtempSync(join(tmpdir(), "server-start-"));
  const server = Bun.spawn([process.execPath, "run", "server.ts"], {
    cwd: join(import.meta.dir, ".."),
    env: {
      PATH: process.env.PATH,
      NODE_ENV: "production",
      PORT: "0",
      NETWORK_SERVERS: "https://book.example.org,book.exmaple",
      // All of them, or a developer's own site would be the one that is started.
      ...Object.fromEntries(dataSettings.map((setting) => [setting, join(data, `${setting}.json`)])),
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [said, complained, code] = await Promise.all([new Response(server.stdout).text(), new Response(server.stderr).text(), server.exited]);
  expect(code).not.toBe(0);
  expect(complained).toContain("NETWORK_SERVERS has to be a list of addresses like https://book.example.org, and this is not one: book.exmaple");
  expect(said).not.toContain("Ready on");
}, 20_000);
