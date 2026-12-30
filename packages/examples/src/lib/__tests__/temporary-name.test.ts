import { expect, test } from "bun:test";
import { readFileSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { temporaryName } from "../temporary-name";
import { tmpPath } from "./meeting-fixtures";

// While a new container takes over from an old one, two processes write the same files.

const JSON_FILE = join(import.meta.dir, "../json-file.ts");
const write = (path: string, who: string) =>
  Bun.spawn([process.execPath, "-e", `const { writeJsonFile } = await import(${JSON.stringify(JSON_FILE)}); for (let i = 0; i < 1000; i += 1) writeJsonFile(${JSON.stringify(path)}, { who: "${who}", filler: "x".repeat(20_000) });`], { stderr: "pipe" });

test("two processes that write at the same time both can, and the file is whole", async () => {
  const path = tmpPath(`both_${crypto.randomUUID()}`);
  const both = [write(path, "older"), write(path, "newer")];
  expect(await Promise.all(both.map(async (p) => [await p.exited, await new Response(p.stderr).text()]))).toEqual([[0, ""], [0, ""]]);
  expect(JSON.parse(readFileSync(path, "utf-8")).filler).toHaveLength(20_000);
  expect(readdirSync(dirname(path)).filter((f) => f.startsWith(basename(path)))).toEqual([basename(path)]);
}, 30_000);

test("what a process that died left there goes, because it can have names in it", () => {
  const path = tmpPath(`left_${crypto.randomUUID()}`);
  const [old, recent, before] = [`${path}.dead.tmp`, `${path}.alive.tmp`, `${path}.tmp`];
  for (const file of [path, old, recent, before]) writeFileSync(file, "Anna");
  const longAgo = new Date(Date.now() - 3_600_000);
  for (const file of [path, old, before]) utimesSync(file, longAgo, longAgo);
  temporaryName(path);
  expect(readdirSync(dirname(path)).filter((f) => f.startsWith(basename(path))).sort()).toEqual([basename(path), basename(recent)].sort());
});
