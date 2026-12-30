import { expect, test } from "bun:test";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { tmpPath } from "../../__tests__/meeting-fixtures";
import { databasePath } from "../../database";
import { forgetText, openImports, type ImportRecord } from "../imports";

const RECORD: ImportRecord = {
  id: "i1", owner: "https://issuer.test#owner", createdAt: 1, name: "Studio", calendarIds: ["c1"], doing: null, saidYesTo: null, zone: "Europe/Berlin", by: null, parts: [{ label: null, resourceIds: ["c1"] }],
  wholeDays: "close", link: null, fingerprint: "f", until: "2037-01-01", repeats: false, untilChosen: false, readAt: 1, oldRows: null, unsure: [], free: [{ id: "f1", wholeDay: true, choice: "close", line: null }], guessed: [], textDeleted: false,
};
const LEFT_OUT: ImportRecord = {
  ...RECORD,
  notInTable: "Anna Beispiel, every Monday\nBen",
  unsure: [
    { when: null, what: "Row 7: anna@example.org, 2", in: null, note: null, reason: "anna beispiel said it is off", copied: false, day: null, row: 7 },
    { when: "Mon 4 Jan, 08:00", what: "Ben", in: "Room 1", note: "ben@example.org", reason: "has no end", copied: false, day: "4 Jan" },
  ],
  free: [{ id: "f1", wholeDay: true, choice: "close", line: { when: "Tue 5 Jan", what: "Anna Beispiel’s birthday", in: null, note: null } }],
};

test("somebody who wants to be forgotten goes, by address or by name, and what is left out stays counted", () => {
  const store = openImports(tmpPath(`imports_${crypto.randomUUID()}`));
  store.put(LEFT_OUT);
  expect(store.erase("ANNA@example.org")).toBe(1);
  expect(store.list()[0]?.unsure[0]).toMatchObject({ what: "Row 7: text deleted", reason: "was left out by your assistant, and its reason is deleted", copied: false });
  expect(store.erase("anna beispiel")).toBe(1);
  expect(store.list()[0]?.unsure[1]).toEqual(LEFT_OUT.unsure[1]);
  expect(JSON.stringify(store.list()).toLowerCase()).not.toContain("anna");
  expect(store.list()[0]?.notInTable).toContain("Ben");
  expect(store.erase(" ")).toBe(0);
});

test("a name that only an assistant's reason has is found there too", () => {
  const store = openImports(tmpPath(`imports_${crypto.randomUUID()}`));
  store.put({ ...LEFT_OUT, unsure: LEFT_OUT.unsure.map((u) => ({ ...u, what: "?", in: null, note: null })), notInTable: undefined, free: [] });
  expect(store.erase("Anna Beispiel")).toBe(1);
  expect(JSON.stringify(store.list())).not.toContain("anna");
});

test("without its text an import keeps when, how many, and why where the reason is one of ours", () => {
  const without = forgetText(LEFT_OUT);
  expect(without.textDeleted).toBe(true);
  expect(without.unsure.map((u) => [u.when, u.reason])).toEqual([[null, "was left out by your assistant, and its reason is deleted"], ["Mon 4 Jan, 08:00", "has no end"]]);
  for (const said of ["Anna", "Ben", "Room 1", "example.org"]) expect(JSON.stringify(without).toLowerCase()).not.toContain(said.toLowerCase());
});

test("what another process wrote is there, and is not written over", () => {
  const path = tmpPath(`imports_${crypto.randomUUID()}`);
  const [older, newer] = [openImports(path), openImports(path)];
  older.put(RECORD);
  newer.put({ ...RECORD, id: "i2" });
  expect(older.list().map((r) => r.id)).toEqual(["i1", "i2"]);
});

test("an import is there again after a restart, in a file only this user can read", () => {
  const path = tmpPath(`imports_${crypto.randomUUID()}`);
  openImports(path).put(RECORD);
  expect(openImports(path).list()).toEqual([RECORD]);
  expect(statSync(databasePath(dirname(path))).mode & 0o777).toBe(0o600);
});

test("one that cannot be read is not left out: what the switch compares with would be gone", () => {
  const path = tmpPath(`imports_${crypto.randomUUID()}`);
  const stored = JSON.stringify({ rows: [RECORD, { ...RECORD, id: "i2", parts: "?" }] });
  writeFileSync(path, stored);
  expect(() => openImports(path)).toThrow("cannot be read");
  expect(readFileSync(path, "utf-8")).toBe(stored);
});
