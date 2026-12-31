import { describe, expect, test } from "bun:test";
import { calendarGuide } from "../calendar-guide";
import { CreateCalendarArgs, toCreateInput } from "../calendars-mcp";
import { DEFAULT_WEEK } from "../my-calendars";
import { itemsOf } from "../people-list";
import { startingPoints } from "../starting-points";
import { fromWeek, toWeek, weekInWords } from "../weekly-hours";
import { OWNER } from "./meeting-fixtures";
import { setupPasses } from "./pass-fixtures";

const NINE_TO_FIVE = [{ start: "09:00", end: "17:00" }];

describe("what a calendar can be started from", () => {
  test("each is the call the guide gives an agent for that example, and the last is blank", () => {
    const { examples, company } = calendarGuide();
    const points = startingPoints();
    for (const point of points.slice(0, -1)) {
      const step = (point.id === "team" ? company : examples.find((e) => e.example === point.id))?.steps[0];
      expect(step?.tool).toBe("create_calendar");
      expect(point.args).toEqual(CreateCalendarArgs.parse(step?.arguments));
      expect(point.args.name).not.toBe("");
    }
    expect(points.at(-1)).toMatchObject({ id: "empty", args: { name: "", slot_minutes: 30, weekly_hours: fromWeek(DEFAULT_WEEK) } });
  });

  test("nothing is offered that cannot be built, and what is built in full comes first", () => {
    const { examples } = calendarGuide();
    const builds = startingPoints().flatMap(({ id }) => examples.find((e) => e.example === id)?.mcp_can_build ?? []);
    expect(builds).toEqual(["yes", "yes", "partly", "partly", "partly"]);
  });

  test("each says what it is with the numbers of the example", () => {
    expect(startingPoints().map((p) => [p.title, p.note])).toEqual([
      ["Appointments", "30 minutes each"],
      ["People or rooms", "Each with own hours"],
      ["Restaurant", "Guests pick a table"],
      ["Class", "12 places"],
      ["Numbered seats", "People pick a seat"],
      ["Parking", "48 spots, always open"],
      ["Something else", "Set it up yourself"],
    ]);
  });

  test("every one is accepted unchanged, and the blank one once it has a name", async () => {
    const { calendars } = setupPasses();
    for (const { args, plan } of startingPoints()) {
      const made = await calendars.create(OWNER, toCreateInput({ ...args, name: args.name || "Mine" }));
      if (!made.ok) throw new Error(made.error);
      // What was drawn to pick from is what was made.
      expect(made.value.floor && itemsOf(made.value.floor).map((i) => i.name)).toEqual((args.people_or_rooms ?? plan?.items)?.map((i) => i.name) ?? null);
    }
  });
});

describe("a week, by the names of its days and in words", () => {
  test("goes to the kept week and back", () => {
    const named = { monday: [{ from: "09:00", to: "12:00" }], sunday: [{ from: "10:00", to: "24:00" }] };
    expect(toWeek(named)).toEqual({ 0: [{ start: "10:00", end: "24:00" }], 1: [{ start: "09:00", end: "12:00" }] });
    expect(fromWeek(toWeek(named))).toEqual(named);
    expect(fromWeek({ 1: NINE_TO_FIVE, 2: [] })).toEqual({ monday: [{ from: "09:00", to: "17:00" }] });
  });

  test("reads as somebody would say it", () => {
    const allDay = [{ start: "00:00", end: "24:00" }];
    const evening = [{ start: "18:00", end: "19:00" }];
    expect(weekInWords(DEFAULT_WEEK)).toBe("Mon to Fri 09:00 to 17:00");
    expect(weekInWords(Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, allDay])))).toBe("Every day around the clock");
    expect(weekInWords({ 2: evening, 4: evening, 6: [{ start: "09:00", end: "10:00" }] })).toBe("Tue and Thu 18:00 to 19:00, Sat 09:00 to 10:00");
    expect(weekInWords({ 5: [{ start: "09:00", end: "12:00" }, { start: "13:00", end: "17:00" }] })).toBe("Fri 09:00 to 12:00 and 13:00 to 17:00");
    expect(weekInWords({ 1: evening, 3: evening, 5: evening })).toBe("Mon, Wed and Fri 18:00 to 19:00");
    expect(weekInWords({ 6: NINE_TO_FIVE, 0: NINE_TO_FIVE })).toBe("Sat and Sun 09:00 to 17:00");
    expect(weekInWords({})).toBe("Closed all week");
  });
});
