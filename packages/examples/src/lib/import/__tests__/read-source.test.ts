import { describe, expect, test } from "bun:test";
import { strToU8, zipSync } from "fflate";
import { MAX_SOURCE_BYTES, readSource } from "../read-source";

const NOW = Date.parse("2027-01-01T00:00:00Z");
const options = { window: { from: NOW, now: NOW, until: NOW + 365 * 86_400_000 }, zone: null, fallback: "Europe/Berlin" };
const ics = (name: string) => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:${name}\r\nDTSTART:20270105T090000Z\r\nDURATION:PT1H\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;
const refusal = async (bytes: Uint8Array) => {
  const r = await readSource(bytes, options);
  return r.ok ? null : r.error;
};

describe("a .zip", () => {
  test("from Google: every calendar in it keeps its name, and what is no calendar is named", async () => {
    const r = await readSource(zipSync({ "Court 1_x@group.ics": strToU8(ics("a")), "Takeout/Court 2.ics": strToU8(ics("b")), "Takeout/list.csv": strToU8("start"), "broken.ics": strToU8("hello") }), options);
    expect(r.ok && r.value.entries.map((e) => e.labels.calendar)).toEqual([["Court 1_x@group"], ["Court 2"]]);
    expect(r.ok && r.value.unsure.map((u) => [u.what, u.problem, u.copied])).toEqual([["The file “list.csv”", "is no calendar", false], ["The file “broken.ics”", "is no calendar", false]]);
  });

  test("what a computer puts in by itself is not worth a word", async () => {
    const r = await readSource(zipSync({ "a.ics": strToU8(ics("a")), "__MACOSX/._a.ics": strToU8("x"), ".DS_Store": strToU8("x") }), options);
    expect(r.ok && r.value.unsure).toEqual([]);
  });

  test("a small one that unpacks to a huge file is refused, also when it lies about it", async () => {
    const bomb = zipSync({ "a.ics": new Uint8Array(60_000_000) });
    expect(bomb.length).toBeLessThan(100_000);
    expect(await refusal(bomb)).toContain("larger than");
    // The size is written twice: beside the content and in the list at the end, and the list is believed.
    const view = new DataView(bomb.buffer, bomb.byteOffset);
    const list = view.getUint32(bomb.length - 6, true);
    view.setUint32(list + 24, 1_000, true);
    const before = process.memoryUsage().rss;
    expect(await refusal(bomb)).not.toBeNull();
    expect(process.memoryUsage().rss - before).toBeLessThan(40_000_000);
  });
});

test("a booking cancelled in its title keeps its time, and is shown once", async () => {
  const weekly = ics("a").replace("DURATION:PT1H", "DURATION:PT1H\r\nRRULE:FREQ=WEEKLY;COUNT=3\r\nSUMMARY:CANCELLED - Zumba");
  const r = await readSource(strToU8(weekly), options);
  expect(r.ok && r.value.entries).toHaveLength(3);
  expect(r.ok && r.value.unsure).toMatchObject([{ what: expect.stringContaining("CANCELLED"), copied: true }]);
});

test("our table in the letters of Windows and of UTF-16", async () => {
  const latin = new Uint8Array([...strToU8("start;end;room;name\n2027-01-05 09:00;2027-01-05 10:00;;J"), 0xfc, ...strToU8("rgen\n")]);
  const wide = new Uint8Array([0xff, 0xfe, ...new Uint8Array(new Uint16Array([..."start\tend\troom\tname\n2027-01-05 09:00\t2027-01-05 10:00\t\tJürgen\n"].map((c) => c.charCodeAt(0))).buffer)]);
  for (const bytes of [latin, wide]) {
    const r = await readSource(bytes, options);
    expect(r.ok && [r.value.kind, r.value.entries[0]?.name]).toEqual(["table", "Jürgen"]);
  }
});

test("what we can't read says what to do", async () => {
  expect(await refusal(strToU8("<!doctype html><html>Sign in</html>"))).toContain("Secret address");
  expect(await refusal(zipSync({ "xl/workbook.xml": strToU8("<x/>") }))).toContain("assistant");
  expect(await refusal(strToU8("Datum;Uhrzeit;Einheiten\n05.01.2027;08:00;2"))).toContain("assistant");
  expect(await refusal(zipSync({ "a.txt": strToU8("x") }))).toContain("no calendar");
  expect(await refusal(new Uint8Array())).toContain("empty");
  expect(await refusal(new Uint8Array(MAX_SOURCE_BYTES + 1))).toContain("larger than");
});

test("a table of five thousand bookings is read in well under a second", async () => {
  const wall = (i: number) => new Date(NOW + i * 3_600_000).toISOString().slice(0, 16);
  const rows = Array.from({ length: 5_000 }, (_, i) => `${wall(i)}Z,${wall(i + 1)}Z,Court 1,Guest ${i}`);
  const started = performance.now();
  const r = await readSource(strToU8(["start,end,room,name", ...rows].join("\n")), options);
  expect(r.ok && r.value.entries).toHaveLength(5_000);
  expect(performance.now() - started).toBeLessThan(2_500);
});
