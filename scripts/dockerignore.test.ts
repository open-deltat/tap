import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// One exception was enough to break every update and restore of a self-hosted site: Docker opened
// self-host/data to look for it, and that folder belongs to root. CI cannot see that, because its
// checkout has no such folder.
test("no exception makes Docker look into the folders it leaves out", () => {
  const lines = readFileSync(join(import.meta.dir, "..", ".dockerignore"), "utf8").split("\n");
  expect(lines).toContain("self-host");
  expect(lines.filter((line) => line.startsWith("!"))).toEqual([]);
});
