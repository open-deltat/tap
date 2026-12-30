import { expect, test } from "bun:test";
import { readdirSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { tmpPath } from "../../__tests__/meeting-fixtures";
import { openUnderway } from "../underway";

const OWNER = "https://issuer.test#owner";

test("another process sees that somebody's import is running, and that it is done", async () => {
  const folder = tmpPath(`underway_${crypto.randomUUID()}`);
  const [here, there] = [openUnderway(folder), openUnderway(folder)];
  const done = Promise.withResolvers<void>();
  const work = here.during(OWNER, () => done.promise);
  expect([here.isBusy(OWNER), there.isBusy(OWNER), there.isBusy("somebody else")]).toEqual([true, true, false]);
  const waited = there.untilFree(OWNER);
  done.resolve();
  await work;
  expect(await waited).toBe(true);
  expect(there.isBusy(OWNER)).toBe(false);
});

test("a process that died is not waited for, and its name is in no file", async () => {
  const folder = tmpPath(`underway_${crypto.randomUUID()}`);
  const [here, there] = [openUnderway(folder), openUnderway(folder)];
  const done = Promise.withResolvers<void>();
  const work = here.during(OWNER, () => done.promise);
  const files = readdirSync(folder);
  expect(files.join()).not.toContain("issuer");
  const longAgo = new Date(Date.now() - 6_000);
  files.forEach((f) => utimesSync(join(folder, f), longAgo, longAgo));
  expect(there.isBusy(OWNER)).toBe(false);
  done.resolve();
  await work;
});

test("work that fails is over too", async () => {
  const underway = openUnderway(tmpPath(`underway_${crypto.randomUUID()}`));
  await expect(underway.during(OWNER, () => Promise.reject(new Error("no")))).rejects.toThrow("no");
  expect(underway.isBusy(OWNER)).toBe(false);
});
