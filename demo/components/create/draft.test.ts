import { describe, expect, test } from "bun:test";
import { startingPoints } from "@open-deltat/examples/lib/starting-points";
import { calendarZones } from "@open-deltat/examples/lib/my-calendars";
import { CreateCalendarArgs } from "@open-deltat/examples/lib/calendars-mcp";
import { newPerson } from "@/components/people/people-draft";
import { agentMessage, calendarInWords, createTask, EXAMPLE_CALENDAR } from "./agent-message";
import { argsOf, EMPTY_DRAFT, nameOf, priceCentsOf, settingsOf, withSettings, zoneFor } from "./draft";

const points = startingPoints();
const point = (id: string) => {
  const found = points.find((p) => p.id === id);
  if (!found) throw new Error(`${id} is not offered`);
  return found;
};

describe("an example becomes the filled form", () => {
  test.each(points.map((p) => [p.id, p] as const))("%s, pressed at once, is the example's own call in the visitor's zone", (_, p) => {
    const sent = argsOf(EMPTY_DRAFT, p, "Europe/Lisbon");
    expect(CreateCalendarArgs.safeParse(sent).success).toBe(true);
    // What the example leaves to the defaults is written out, and means the same.
    const price = p.args.price ? { currency: "EUR", ...p.args.price } : undefined;
    expect(sent).toEqual({ capacity: 1, buffer_minutes: 0, takes_meeting_requests: false, ...p.args, price, timezone: "Europe/Lisbon" });
  });

  test("a change belongs to the example it was made on, the name and zone to all of them", () => {
    const [gym, parking] = [point("gym"), point("parking")];
    const draft = withSettings({ ...EMPTY_DRAFT, name: "Yoga", timezone: "Asia/Tokyo" }, gym, { places: "20" });
    expect(settingsOf(draft, gym).places).toBe("20");
    expect(settingsOf(draft, parking)).toEqual(settingsOf(EMPTY_DRAFT, parking));
    expect([nameOf(draft, gym), nameOf(draft, parking)]).toEqual(["Yoga", "Yoga"]);
    expect(argsOf(draft, parking, "Europe/Lisbon").timezone).toBe("Asia/Tokyo");
  });

  test("somebody added to the team is sent with the others, who stay as they were", () => {
    const team = point("team");
    const people = settingsOf(EMPTY_DRAFT, team).people ?? [];
    const draft = withSettings(EMPTY_DRAFT, team, { people: [...people, { ...newPerson(), name: "Dana" }] });
    expect(argsOf(draft, team, "UTC").people_or_rooms).toEqual([...(team.args.people_or_rooms ?? []), { name: "Dana" }]);
  });

  test("an emptied name stays empty and does not fall back to the example's", () => {
    expect(nameOf({ ...EMPTY_DRAFT, name: "" }, point("gym"))).toBe("");
  });

  test.each([
    ["", undefined, null],
    ["12,50", { amount: 12.5, currency: "EUR" }, 1250],
    ["0", { amount: 0, currency: "EUR" }, 0],
  ])("a price typed as %p", (price, sent, cents) => {
    const draft = withSettings(EMPTY_DRAFT, point("gym"), { price });
    expect(argsOf(draft, point("gym"), "UTC").price).toEqual(sent);
    expect(priceCentsOf(settingsOf(draft, point("gym")))).toBe(cents);
  });
});

describe("the visitor's zone", () => {
  test.each([
    ["Europe/Berlin", "Europe/Berlin"],
    ["Asia/Calcutta", "Asia/Calcutta"],
    ["Etc/GMT+3", "UTC"],
    [null, "UTC"],
  ])("%p starts as %p", (own, zone) => expect(zoneFor(own, calendarZones())).toBe(zone));
});

describe("the message for an agent", () => {
  test("names the address it was given, and the command with it", () => {
    const said = agentMessage("https://example.test/mcp", createTask(EXAMPLE_CALENDAR));
    expect(said).toContain("claude mcp add --transport http deltat https://example.test/mcp");
    expect(said).toContain(EXAMPLE_CALENDAR);
    expect(said).not.toContain("delt.at");
  });

  test("describes the calendar in the form", () => {
    const gym = point("gym");
    const draft = withSettings({ ...EMPTY_DRAFT, name: "Yoga with Ana" }, gym, { places: "20", freeAfter: "15", price: "12.5", asksFirst: true });
    const said = calendarInWords(argsOf(draft, gym, "Europe/Lisbon"), gym);
    expect(said).toBe(
      "“Yoga with Ana”, time zone Europe/Lisbon, 60-minute slots, open Tue and Thu 18:00 to 19:00, Sat 09:00 to 10:00, 20 places at the same time, 15 minutes kept free after each booking, 12.5 EUR for one booking, I approve each booking myself."
    );
  });

  test("asks for a name where there is none, and points at the plan where there is one", () => {
    expect(calendarInWords(argsOf(EMPTY_DRAFT, point("empty"), "UTC"), point("empty"))).toStartWith("ask me for its name, ");
    expect(calendarInWords(argsOf(EMPTY_DRAFT, point("restaurant"), "UTC"), point("restaurant"))).toContain("the floor plan of the restaurant example");
  });
});
