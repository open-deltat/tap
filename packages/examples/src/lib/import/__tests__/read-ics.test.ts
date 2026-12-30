import { describe, expect, test } from "bun:test";
import { readIcs, type IcsOptions } from "../read-ics";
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
const read = async (text: string, options: Partial<IcsOptions> = {}) => {
  const result = await readIcs(text, { window: WINDOW, fallback: "Europe/Berlin", ...options });
  if (!result.ok) throw new Error(result.error);
  return result.value;
};
const ahead = async (text: string) => (await read(text)).entries.filter((e) => e.end > NOW).map((e) => `${iso(e.start)} ${iso(e.end)}`);
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 16);

const TUESDAYS = ["UID:tue", "DTSTART;TZID=Europe/Berlin:20270105T090000", "DTEND;TZID=Europe/Berlin:20270105T100000", "SUMMARY:Court 1"];
/** One date of it, changed. */
const changed = (day: string, ...lines: string[]) => ["UID:tue", `RECURRENCE-ID;TZID=Europe/Berlin:${day}T090000`, ...lines];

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

  test("cancelled and free entries are left out by name, one without an end is shown, and tentative ones are kept", async () => {
    const at = (uid: string, ...more: string[]) => [`UID:${uid}`, `SUMMARY:Entry ${uid}`, "DTSTART:20270105T090000Z", "DTEND:20270105T100000Z", ...more];
    const r = await read(
      file(at("a", "STATUS:CANCELLED"), at("b", "TRANSP:TRANSPARENT"), at("c", "X-MICROSOFT-CDO-BUSYSTATUS:FREE"), at("d", "STATUS:TENTATIVE"), ["UID:e", "DTSTART:20270105T090000Z", "SUMMARY:Reminder"])
    );
    const start = Date.parse("2027-01-05T09:00:00Z");
    const at9 = { start, end: start + 3_600_000, wholeDay: false };
    expect(r.leftOut).toMatchObject({ cancelled: [{ what: "Entry a", at: at9 }] });
    expect(r.free).toMatchObject([{ what: "Entry b", at: at9, days: [] }, { what: "Entry c", at: at9, days: [] }]);
    expect(r.unsure).toMatchObject([{ what: "Reminder", at: { start, end: null }, problem: "has no end", copied: false }]);
    expect(r.entries.map((e) => [e.uid, e.unconfirmed])).toEqual([["d", true]]);
  });

  describe("marked as free", () => {
    const free = async (...events: (readonly string[])[]) => (await read(file(...events.map((e) => [...e, "TRANSP:TRANSPARENT"])))).free;
    const off = ["UID:off", "SUMMARY:Closed", "DTSTART;VALUE=DATE:20270215", "DTEND;VALUE=DATE:20270217"];

    test("whole days are there with every date they have, also as a time from midnight to midnight", async () => {
      const midnights = ["UID:m", "DTSTART;TZID=Europe/Berlin:20270215T000000", "DTEND;TZID=Europe/Berlin:20270217T000000"];
      const span = ["2027-02-14T23:00", "2027-02-16T23:00", true];
      for (const event of [off, midnights]) expect((await free(event)).map((f) => f.days.map((d) => [iso(d.start), iso(d.end), d.wholeDay]))).toEqual([[span]]);
      expect((await free([...off, "RRULE:FREQ=MONTHLY;COUNT=3"]))[0]?.days).toHaveLength(3);
    });

    test("with two calendars in one file, each says which calendar it is in", async () => {
      const court = (name: string) => file([...off, "TRANSP:TRANSPARENT"]).replace("BEGIN:VEVENT", `X-WR-CALNAME:${name}\r\nBEGIN:VEVENT`);
      const both = (await read(`${court("Court 1")}\r\n${court("Court 2")}`)).free;
      expect(both.map((f) => f.room)).toEqual(["Court 1", "Court 2"]);
      expect(new Set(both.map((f) => f.id)).size).toBe(2);
    });

    test("one without an end is there too, since its time is not taken", async () => {
      expect(await free(["UID:e", "DTSTART:20270105T090000Z", "SUMMARY:Call"])).toMatchObject([{ what: "Call", at: { end: null }, days: [] }]);
    });

    test("one is known again under another UID, and is another one as soon as it says something else", async () => {
      const idOf = async (...lines: string[]) => (await free(lines))[0]?.id;
      const before = await idOf(...off);
      expect(await idOf("UID:other", ...off.slice(1), "DESCRIPTION:A note")).toBe(before);
      for (const changed of [["UID:off", "SUMMARY:Water damage", ...off.slice(2)], [...off.slice(0, 3), "DTEND;VALUE=DATE:20270218"], [...off, "LOCATION:Court 2"]]) expect(await idOf(...changed)).not.toBe(before);
    });
  });

  test("a calendar that takes everything back takes nothing up", async () => {
    expect((await read(wrap(["METHOD:CANCEL"], [TUESDAYS]))).entries).toEqual([]);
  });
});

describe("one UID for several bookings", () => {
  const event = (hour: string, ...more: string[]) => ["UID:same", `DTSTART:20270105T${hour}0000Z`, "DURATION:PT1H", ...more];

  test("they are all there", async () => {
    expect(await ahead(file(event("09"), event("11"), event("13")))).toHaveLength(3);
  });

  test("one that is there twice, word for word, is one", async () => {
    expect(await ahead(file(event("09"), event("09")))).toHaveLength(1);
  });

  test("of two versions the newer counts, and the older one's time is shown", async () => {
    const r = await read(file(event("15", "SEQUENCE:2", "SUMMARY:Visit"), event("09", "SEQUENCE:1", "SUMMARY:Visit")));
    expect(r.entries.map((e) => iso(e.start))).toEqual(["2027-01-05T15:00"]);
    expect(r.unsure).toMatchObject([{ what: "Visit", at: { start: Date.parse("2027-01-05T09:00:00Z") }, copied: false }]);
  });

  test("without any UID, each is its own", async () => {
    const bare = (hour: string) => event(hour).slice(1);
    const uids = (await read(file(bare("09"), bare("11"), bare("11")))).entries.map((e) => e.uid);
    expect([uids.length, new Set(uids).size]).toEqual([3, 3]);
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

  test("end when they say, also when that is written by their own clock", async () => {
    expect(await ahead(file([...TUESDAYS, "RRULE:FREQ=WEEKLY;UNTIL=20270119T090000"]))).toHaveLength(3);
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
    const times = await ahead(
      file(
        [...TUESDAYS, "RRULE:FREQ=WEEKLY;COUNT=6", "EXDATE;TZID=Europe/Berlin:20270112T090000", "RDATE;TZID=Europe/Berlin:20270107T090000"],
        changed("20270119", "DTSTART;TZID=Europe/Berlin:20270120T140000", "DTEND;TZID=Europe/Berlin:20270120T150000"),
        changed("20270126", "DTSTART;TZID=Europe/Berlin:20270126T090000", "DTEND;TZID=Europe/Berlin:20270126T100000", "STATUS:CANCELLED")
      )
    );
    expect(times.map((t) => t.slice(0, 16)).sort()).toEqual(["2027-01-05T08:00", "2027-01-07T08:00", "2027-01-20T13:00", "2027-02-02T08:00", "2027-02-09T08:00"]);
  });

  test("a date moved without an end stays as long as the others", async () => {
    const times = await ahead(file([...TUESDAYS, "RRULE:FREQ=WEEKLY;COUNT=2"], changed("20270112", "DTSTART;TZID=Europe/Berlin:20270112T150000")));
    expect(times).toEqual(["2027-01-05T08:00 2027-01-05T09:00", "2027-01-12T14:00 2027-01-12T15:00"]);
  });

  test("a date and all after it, moved together", async () => {
    const later = ["UID:tue", "RECURRENCE-ID;RANGE=THISANDFUTURE;TZID=Europe/Berlin:20270119T090000", "DTSTART;TZID=Europe/Berlin:20270120T110000", "DTEND;TZID=Europe/Berlin:20270120T130000"];
    expect(await ahead(file([...TUESDAYS, "RRULE:FREQ=WEEKLY;COUNT=4"], later))).toEqual([
      "2027-01-05T08:00 2027-01-05T09:00",
      "2027-01-12T08:00 2027-01-12T09:00",
      "2027-01-20T10:00 2027-01-20T12:00",
      "2027-01-27T10:00 2027-01-27T12:00",
    ]);
  });

  test("a change written in UTC still finds its date", async () => {
    const times = await ahead(file([...TUESDAYS, "RRULE:FREQ=WEEKLY;COUNT=2"], ["UID:tue", "RECURRENCE-ID:20270112T080000Z", "DTSTART:20270112T120000Z", "DTEND:20270112T130000Z"]));
    expect(times).toEqual(["2027-01-05T08:00 2027-01-05T09:00", "2027-01-12T12:00 2027-01-12T13:00"]);
  });

  test("whole days repeat as days, with the last one included", async () => {
    const times = await ahead(file(["UID:w", "DTSTART;VALUE=DATE:20270322", "RRULE:FREQ=WEEKLY;UNTIL=20270405", "EXDATE;VALUE=DATE:20270329"]));
    expect(times).toEqual(["2027-03-21T23:00 2027-03-22T23:00", "2027-04-04T22:00 2027-04-05T22:00"]);
  });
});

describe("what a copy goes without", () => {
  test("descriptions, tasks and the like are named, once each", async () => {
    const task = ["BEGIN:VTODO", "UID:t", "SUMMARY:Order towels", "END:VTODO"];
    const r = await read(wrap(task, [[...TUESDAYS, "DESCRIPTION:Bring shoes"], ["UID:2", "DTSTART:20270105T150000Z", "DURATION:PT1H", "DESCRIPTION:Second"]]));
    expect(r.notUsed).toHaveLength(2);
    expect(JSON.stringify(r.notUsed)).toContain("Order towels");
    expect(JSON.stringify(r.notUsed)).toContain("Bring shoes");
  });

  test("busy times that are no bookings are shown as not copied", async () => {
    const busy = ["BEGIN:VFREEBUSY", "UID:b", "DTSTAMP:20270101T000000Z", "FREEBUSY;FBTYPE=BUSY:20270105T090000Z/20270105T100000Z", "END:VFREEBUSY"];
    expect((await read(wrap(busy, [TUESDAYS]))).unsure).toMatchObject([{ what: "Times marked as busy", copied: false }]);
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

  test("a made-up zone goes by the rules the file brings along, also after the clocks change", async () => {
    const newYork = [
      "BEGIN:VTIMEZONE", "TZID:Customized Time Zone",
      "BEGIN:STANDARD", "DTSTART:16010101T020000", "TZOFFSETFROM:-0400", "TZOFFSETTO:-0500", "RRULE:FREQ=YEARLY;BYDAY=1SU;BYMONTH=11", "END:STANDARD",
      "BEGIN:DAYLIGHT", "DTSTART:16010101T020000", "TZOFFSETFROM:-0500", "TZOFFSETTO:-0400", "RRULE:FREQ=YEARLY;BYDAY=2SU;BYMONTH=3", "END:DAYLIGHT",
      "END:VTIMEZONE",
    ];
    const at = (day: string) => [`UID:${day}`, `DTSTART;TZID=Customized Time Zone:${day}T090000`, "DURATION:PT1H"];
    const weekly = ["UID:weekly", "DTSTART;TZID=Customized Time Zone:20270312T090000", "DURATION:PT1H", "RRULE:FREQ=WEEKLY;COUNT=2"];
    expect((await ahead(wrap(newYork, [at("20270105"), at("20270705"), weekly]))).map((t) => t.slice(0, 16))).toEqual(["2027-01-05T14:00", "2027-07-05T13:00", "2027-03-12T14:00", "2027-03-19T13:00"]);
  });

  test("a name nobody can place is asked about, its bookings are shown, and the answer is used", async () => {
    const text = file(["UID:1", "SUMMARY:Lesson", "DTSTART;TZID=IST:20270105T090000", "DURATION:PT1H"]);
    const r = await read(text);
    expect([r.unknownZones, r.entries]).toEqual([["IST"], []]);
    expect(r.unsure).toMatchObject([{ what: "Lesson", said: expect.stringContaining("IST"), copied: false }]);
    expect(iso((await read(text, { zoneNames: { IST: "Asia/Kolkata" } })).entries[0]?.start ?? 0)).toBe("2027-01-05T03:30");
  });

  test("the calendar is where most of its entries are, unless it says or the owner does", async () => {
    const tokyo = ["UID:1", "DTSTART;TZID=Asia/Tokyo:20270105T090000", "DURATION:PT1H"];
    expect((await read(file(tokyo, ["UID:2", "DTSTART;VALUE=DATE:20270106"]))).zone).toBe("Asia/Tokyo");
    expect((await read(wrap(["X-WR-TIMEZONE:UTC"], [tokyo]))).zone).toBe("Asia/Tokyo");
    const chosen = await read(file(tokyo, ["UID:2", "DTSTART;VALUE=DATE:20270106"]), { zone: "America/New_York" });
    expect(iso(chosen.entries[1]?.start ?? 0)).toBe("2027-01-06T05:00");
  });
});

test("who booked is the guest, never the host or a room, and every room counts", async () => {
  const [entry] = (
    await read(
      file([
        "UID:1", "DTSTART:20270105T090000Z", "DURATION:PT1H", "SUMMARY:Consultation", "LOCATION:Main street 1", "DESCRIPTION:Private matter",
        "ORGANIZER;CN=Me:mailto:me@example.com",
        "ATTENDEE;CN=Me:mailto:ME@example.com",
        "ATTENDEE;CUTYPE=ROOM;CN=Blue room:mailto:blue@example.com",
        "ATTENDEE;CUTYPE=ROOM;CN=Red room:mailto:red@example.com",
        "ATTENDEE;CN=Anna Guest;PARTSTAT=ACCEPTED:mailto:anna@example.com",
      ])
    )
  ).entries;
  expect(entry).toMatchObject({ title: "Consultation", name: "Anna Guest", email: "anna@example.com", labels: { room: ["Blue room", "Red room"], place: ["Main street 1"] } });
  expect(JSON.stringify(entry)).not.toContain("Private matter");
});

describe("files that are wrong or meant to hurt", () => {
  const refusal = async (text: string) => {
    const r = await readIcs(text, { window: WINDOW, fallback: "Europe/Berlin" });
    return r.ok ? null : r.error;
  };
  /** The longest anybody else had to wait while `work` ran. */
  const longestWait = async (work: () => Promise<unknown>) => {
    const waits: number[] = [];
    let last = performance.now();
    const beat = setInterval(() => {
      waits.push(performance.now() - last);
      last = performance.now();
    }, 5);
    const result = await work().catch((err: unknown) => err);
    waits.push(performance.now() - last);
    clearInterval(beat);
    return { result, wait: Math.max(...waits) };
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
    expect(r.unsure).toMatchObject([{ what: "Broken", at: null, copied: false }, { what: "Backwards", at: { start: Date.parse("2027-01-05T09:00:00Z") }, problem: "ends before it begins", copied: false }]);
  });

  test.each(["FREQ=DAILY;BYMONTHDAY=31;BYMONTH=2", "FREQ=HOURLY;BYMONTH=2;BYMONTHDAY=30", "FREQ=DAILY;INTERVAL=1000000000", "FREQ=SECONDLY", "FREQ=DAILY;INTERVAL=0"])(
    "%s ends at once",
    async (rule) => {
      const started = performance.now();
      await read(file([...TUESDAYS, `RRULE:${rule}`]));
      expect(performance.now() - started).toBeLessThan(500);
    }
  );

  test("one rule with every hour, minute and second listed keeps nobody waiting for long, and is shown", async () => {
    const upTo = (n: number) => Array.from({ length: n }, (_, i) => i).join(",");
    const rule = `RRULE:FREQ=DAILY;BYHOUR=${upTo(24)};BYMINUTE=${upTo(60)};BYSECOND=${upTo(60)}`;
    const { result, wait } = await longestWait(() => read(file([...TUESDAYS, rule])));
    expect(result).toMatchObject({ entries: [], unsure: [{ what: "Court 1", copied: false }] });
    expect(wait).toBeLessThan(500);
  });

  test("a file made to keep the server busy is stopped, and others get their turn meanwhile", async () => {
    const heavy = Array.from({ length: 30_000 }, (_, i) => [`UID:${i}`, "DTSTART:20200105T090000Z", "DURATION:PT1M", "RRULE:FREQ=MINUTELY;BYDAY=TU"]);
    const { result, wait } = await longestWait(() => read(file(...heavy)));
    expect(result).toBeInstanceOf(TooMuchWork);
    expect(wait).toBeLessThan(400);
  }, 30_000);

  test("an endless number of entries is refused before they fill the memory", async () => {
    const daily = Array.from({ length: 400 }, (_, i) => [`UID:${i}`, "DTSTART:20200105T090000Z", "DURATION:PT1H", "RRULE:FREQ=DAILY"]);
    expect(await refusal(file(...daily))).toContain("more than 50,000");
  });
});
