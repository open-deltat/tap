import { describe, expect, test } from "bun:test";
import { readIcs } from "../read-ics";
import type { Window } from "../source";
import { TooMuchWork } from "../turns";

// What the exports of Google, Apple and Outlook hold, and what they get wrong. Berlin changes its
// clocks on 28 March and 31 October 2027.

const NOW = Date.parse("2027-01-04T08:00:00Z");
const DAY = 86_400_000;
const WINDOW: Window = { from: NOW - 182 * DAY, now: NOW, until: NOW + 365 * DAY };

const file = (...events: readonly (readonly string[])[]) => wrap([], events);
const wrap = (head: readonly string[], events: readonly (readonly string[])[]) =>
  ["BEGIN:VCALENDAR", "VERSION:2.0", ...head, ...events.flatMap((e) => ["BEGIN:VEVENT", ...e, "END:VEVENT"]), "END:VCALENDAR", ""].join("\r\n");
const read = async (text: string, options: { zone?: string; window?: Window } = {}) => {
  const result = await readIcs(text, { window: options.window ?? WINDOW, zone: options.zone, fallback: "Europe/Berlin" });
  if (!result.ok) throw new Error(result.error);
  return result.value;
};
const ahead = async (text: string) => (await read(text)).entries.filter((e) => e.end > NOW).map((e) => `${iso(e.start)} ${iso(e.end)}`);
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 16);

const TUESDAYS = ["UID:tue", "DTSTART;TZID=Europe/Berlin:20270105T090000", "DTEND;TZID=Europe/Berlin:20270105T100000", "SUMMARY:Court 1"];

describe("single entries", () => {
  test("a time in a zone, in UTC, and without a zone", async () => {
    const text = wrap(["X-WR-TIMEZONE:America/New_York"], [
      ["UID:1", "DTSTART;TZID=Europe/Berlin:20270105T090000", "DTEND;TZID=Europe/Berlin:20270105T100000"],
      ["UID:2", "DTSTART:20270105T090000Z", "DURATION:PT45M"],
      ["UID:3", "DTSTART:20270105T090000", "DTEND:20270105T100000"],
    ]);
    expect(await ahead(text)).toEqual(["2027-01-05T08:00 2027-01-05T09:00", "2027-01-05T09:00 2027-01-05T09:45", "2027-01-05T14:00 2027-01-05T15:00"]);
  });

  test("whole days run from midnight to midnight there, also over a clock change", async () => {
    const { entries } = await read(file(["UID:h", "DTSTART;VALUE=DATE:20270327", "DTEND;VALUE=DATE:20270329", "SUMMARY:Closed"]));
    expect(entries.map((e) => [iso(e.start), iso(e.end), e.wholeDay])).toEqual([["2027-03-26T23:00", "2027-03-28T22:00", true]]);
  });

  test("a whole day without an end is one day", async () => {
    expect(await ahead(file(["UID:h", "DTSTART;VALUE=DATE:20270110"]))).toEqual(["2027-01-09T23:00 2027-01-10T23:00"]);
  });

  test("cancelled, free and lengthless entries are left out and counted; tentative ones are kept", async () => {
    const at = (uid: string, ...more: string[]) => [`UID:${uid}`, "DTSTART:20270105T090000Z", "DTEND:20270105T100000Z", ...more];
    const r = await read(
      file(at("a", "STATUS:CANCELLED"), at("b", "TRANSP:TRANSPARENT"), at("c", "X-MICROSOFT-CDO-BUSYSTATUS:FREE"), at("d", "STATUS:TENTATIVE"), ["UID:e", "DTSTART:20270105T090000Z", "SUMMARY:Reminder"])
    );
    expect(r.leftOut).toEqual({ cancelled: 1, free: 2, noLength: 1 });
    expect(r.entries.map((e) => [e.uid, e.unconfirmed])).toEqual([["d", true]]);
  });

  test("a calendar that takes everything back takes nothing up", async () => {
    expect((await read(wrap(["METHOD:CANCEL"], [TUESDAYS]))).entries).toEqual([]);
  });
});

describe("repeating entries", () => {
  test("keep their time on the clock when the clocks change", async () => {
    const times = await ahead(file([...TUESDAYS, "RRULE:FREQ=WEEKLY;UNTIL=20271231T225959Z"]));
    expect(times).toHaveLength(52);
    expect(times).toContain("2027-03-23T08:00 2027-03-23T09:00");
    expect(times).toContain("2027-03-30T07:00 2027-03-30T08:00");
    expect(times).toContain("2027-11-02T08:00 2027-11-02T09:00");
  });

  test("without an end are written out for a year", async () => {
    const times = await ahead(file([...TUESDAYS, "RRULE:FREQ=WEEKLY"]));
    expect(times.at(-1)?.slice(0, 10)).toBe("2028-01-04");
  });

  test("that began long ago still count today", async () => {
    const old = ["UID:o", "DTSTART;TZID=Europe/Berlin:19970106T180000", "DTEND;TZID=Europe/Berlin:19970106T190000", "RRULE:FREQ=WEEKLY;BYDAY=MO"];
    expect((await ahead(file(old)))[0]).toBe("2027-01-04T17:00 2027-01-04T18:00");
  });

  test("dates that were taken out, moved, cancelled and added", async () => {
    const changed = (day: string, ...lines: string[]) => ["UID:tue", `RECURRENCE-ID;TZID=Europe/Berlin:${day}T090000`, ...lines];
    const times = await ahead(
      file(
        [...TUESDAYS, "RRULE:FREQ=WEEKLY;COUNT=6", "EXDATE;TZID=Europe/Berlin:20270112T090000", "RDATE;TZID=Europe/Berlin:20270107T090000"],
        changed("20270119", "DTSTART;TZID=Europe/Berlin:20270120T140000", "DTEND;TZID=Europe/Berlin:20270120T150000"),
        changed("20270126", "DTSTART;TZID=Europe/Berlin:20270126T090000", "DTEND;TZID=Europe/Berlin:20270126T100000", "STATUS:CANCELLED")
      )
    );
    expect(times.map((t) => t.slice(0, 16)).sort()).toEqual(["2027-01-05T08:00", "2027-01-07T08:00", "2027-01-20T13:00", "2027-02-02T08:00", "2027-02-09T08:00"]);
  });

  test("a change written in UTC still finds its date", async () => {
    const times = await ahead(file([...TUESDAYS, "RRULE:FREQ=WEEKLY;COUNT=2"], ["UID:tue", "RECURRENCE-ID:20270112T080000Z", "DTSTART:20270112T120000Z", "DTEND:20270112T130000Z"]));
    expect(times).toEqual(["2027-01-05T08:00 2027-01-05T09:00", "2027-01-12T12:00 2027-01-12T13:00"]);
  });

  test("whole days repeat as days, with the last one included", async () => {
    const times = await ahead(file(["UID:w", "DTSTART;VALUE=DATE:20270322", "RRULE:FREQ=WEEKLY;UNTIL=20270405", "EXDATE;VALUE=DATE:20270329"]));
    expect(times).toEqual(["2027-03-21T23:00 2027-03-22T23:00", "2027-04-04T22:00 2027-04-05T22:00"]);
  });

  test("of two versions of one entry the newer counts", async () => {
    const v = (sequence: number, hour: string) => ["UID:v", `SEQUENCE:${sequence}`, `DTSTART:20270105T${hour}0000Z`, "DURATION:PT1H"];
    expect(await ahead(file(v(2, "15"), v(1, "09")))).toEqual(["2027-01-05T15:00 2027-01-05T16:00"]);
  });
});

describe("whose clock", () => {
  test("Outlook's names, and paths other writers put in front", async () => {
    const at = (tzid: string) => [`UID:${tzid}`, `DTSTART;TZID=${tzid}:20270105T090000`, "DURATION:PT1H"];
    expect(await ahead(file(at("W. Europe Standard Time"), at("Eastern Standard Time"), at("/citadel.org/20210210_1/Asia/Tokyo")))).toEqual([
      "2027-01-05T08:00 2027-01-05T09:00",
      "2027-01-05T14:00 2027-01-05T15:00",
      "2027-01-05T00:00 2027-01-05T01:00",
    ]);
  });

  test("a made-up zone is read by the calendar's clock, and the owner is told", async () => {
    const r = await read(file(["UID:1", "DTSTART;TZID=Customized Time Zone:20270105T090000", "DURATION:PT1H"]));
    expect(iso(r.entries[0]?.start ?? 0)).toBe("2027-01-05T08:00");
    expect(r.unreadable).toEqual(['the time zone "Customized Time Zone", read as Europe/Berlin']);
  });

  test("the calendar is where most of its entries are, unless it says or the owner does", async () => {
    const tokyo = ["UID:1", "DTSTART;TZID=Asia/Tokyo:20270105T090000", "DURATION:PT1H"];
    expect((await read(file(tokyo, ["UID:2", "DTSTART;VALUE=DATE:20270106"]))).zone).toBe("Asia/Tokyo");
    expect((await read(wrap(["X-WR-TIMEZONE:UTC"], [tokyo]))).zone).toBe("Asia/Tokyo");
    const chosen = await read(file(tokyo, ["UID:2", "DTSTART;VALUE=DATE:20270106"]), { zone: "America/New_York" });
    expect(iso(chosen.entries[1]?.start ?? 0)).toBe("2027-01-06T05:00");
  });
});

test("who booked is the guest, never the host or the room", async () => {
  const [entry] = (
    await read(
      file([
        "UID:1", "DTSTART:20270105T090000Z", "DURATION:PT1H", "SUMMARY:Consultation", "LOCATION:Main street 1", "DESCRIPTION:Private matter",
        "ORGANIZER;CN=Me:mailto:me@example.com",
        "ATTENDEE;CN=Me:mailto:ME@example.com",
        "ATTENDEE;CUTYPE=ROOM;CN=Blue room:mailto:blue@example.com",
        "ATTENDEE;CN=Anna Guest;PARTSTAT=ACCEPTED:mailto:anna@example.com",
      ])
    )
  ).entries;
  expect(entry).toMatchObject({ title: "Consultation", name: "Anna Guest", email: "anna@example.com", labels: { room: "Blue room", place: "Main street 1" } });
  expect(JSON.stringify(entry)).not.toContain("Private matter");
});

describe("files that are wrong or meant to hurt", () => {
  const refusal = async (text: string) => {
    const r = await readIcs(text, { window: WINDOW, fallback: "Europe/Berlin" });
    return r.ok ? null : r.error;
  };

  test("a cut-off file is refused whole: half of it would leave sold times on sale", async () => {
    const text = file(TUESDAYS, ["UID:2", "DTSTART:20270105T090000Z", "DURATION:PT1H", "SUMMARY:Secret Name"]);
    const error = await refusal(text.slice(0, text.indexOf("Secret Name") + 6));
    expect(error).toContain("cut off");
    expect(error).not.toContain("Secret");
  });

  test("one entry that makes no sense is named, and the others are read", async () => {
    const r = await read(file(TUESDAYS, ["UID:x", "DTSTART:garbage", "DURATION:PT1H", "SUMMARY:Broken"], ["UID:y", "DTSTART:20270105T090000Z", "DTEND:20270104T090000Z", "SUMMARY:Backwards"]));
    expect(r.entries.map((e) => e.uid)).toEqual(["tue"]);
    expect(r.unreadable).toEqual(["Broken", "Backwards"]);
  });

  test.each(["FREQ=DAILY;BYMONTHDAY=31;BYMONTH=2", "FREQ=HOURLY;BYMONTH=2;BYMONTHDAY=30", "FREQ=DAILY;INTERVAL=1000000000", "FREQ=SECONDLY", "FREQ=DAILY;INTERVAL=0"])(
    "%s ends at once",
    async (rule) => {
      const started = performance.now();
      await read(file([...TUESDAYS, `RRULE:${rule}`]));
      expect(performance.now() - started).toBeLessThan(500);
    }
  );

  test("a file made to keep the server busy is stopped, and others get their turn meanwhile", async () => {
    const heavy = Array.from({ length: 30_000 }, (_, i) => [`UID:${i}`, "DTSTART:20200105T090000Z", "DURATION:PT1M", "RRULE:FREQ=MINUTELY;BYDAY=TU"]);
    const waits: number[] = [];
    let last = performance.now();
    const beat = setInterval(() => {
      waits.push(performance.now() - last);
      last = performance.now();
    }, 5);
    const result = await readIcs(file(...heavy), { window: WINDOW, fallback: "Europe/Berlin" }).catch((err: unknown) => err);
    clearInterval(beat);
    expect(result).toBeInstanceOf(TooMuchWork);
    expect(Math.max(...waits.slice(1))).toBeLessThan(400);
  }, 30_000);

  test("an endless number of entries is refused before they fill the memory", async () => {
    const daily = Array.from({ length: 400 }, (_, i) => [`UID:${i}`, "DTSTART:20200105T090000Z", "DURATION:PT1H", "RRULE:FREQ=DAILY"]);
    expect(await refusal(file(...daily))).toContain("more than 50,000");
  });
});
