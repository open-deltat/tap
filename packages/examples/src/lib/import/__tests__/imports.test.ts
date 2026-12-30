import { expect, test } from "bun:test";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpPath } from "../../__tests__/meeting-fixtures";
import { openImports, type ImportRecord } from "../imports";

const RECORD: ImportRecord = {
  id: "i1", owner: "https://issuer.test#owner", createdAt: 1, name: "Studio", calendarIds: ["c1"], zone: "Europe/Berlin", by: null, parts: [{ label: null, resourceIds: ["c1"] }],
  wholeDays: "close", link: null, fingerprint: "f", until: "2037-01-01", repeats: false, untilChosen: false, readAt: 1, unsure: [], free: [{ id: "f1", wholeDay: true, choice: "close", line: null }],
};

test("an import is there again after a restart, in a file only this user can read", () => {
  const path = tmpPath(`imports_${crypto.randomUUID()}`);
  openImports(path).put(RECORD);
  expect(openImports(path).list()).toEqual([RECORD]);
  expect(statSync(path).mode & 0o777).toBe(0o600);
});

test("one that cannot be read is not left out: what the switch compares with would be gone", () => {
  const path = tmpPath(`imports_${crypto.randomUUID()}`);
  const stored = JSON.stringify({ rows: [RECORD, { ...RECORD, id: "i2", parts: "?" }] });
  writeFileSync(path, stored);
  expect(() => openImports(path)).toThrow("cannot be read");
  expect(readFileSync(path, "utf-8")).toBe(stored);
});
