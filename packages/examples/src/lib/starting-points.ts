import type { ExampleId } from "../examples/config";
import { calendarGuide } from "./calendar-guide";
import { CreateCalendarArgs } from "./calendars-mcp";
import { toFloorPlanInput } from "./floor-plan-mcp";
import { checkFloorPlan, type FloorPlan } from "./floor-plan";
import { DEFAULT_SLOT_MINUTES, DEFAULT_WEEK } from "./my-calendars";
import { fromWeek } from "./weekly-hours";

// What somebody can start a calendar from on the website: the examples, as the create_calendar call
// the guide gives an agent for them, so neither can drift from the examples or from the other.
//
// One starting point is one calendar. An example that is several (a studio with five classes, a cinema
// with four screens) is offered as one of them: that is a whole calendar, and nobody has the example's
// other four. What needs its calendars together (the evening friends share), or cannot be built (hotel
// nights, shows longer than the longest booking, a stadium), is not offered.

export type StartId = ExampleId | "team" | "empty";

export interface StartingPoint {
  readonly id: StartId;
  readonly title: string;
  readonly note: string;
  /** The call that makes it. The time zone in it is the guide's; whoever starts from it has their own. */
  readonly args: CreateCalendarArgs;
  /** Its tables or seats as they will stand, each with its name for an id, or null. */
  readonly plan: Pick<FloorPlan, "width" | "height" | "items" | "marks"> | null;
}

interface Offered {
  /** An example, or the guide's team on one page. */
  readonly id: ExampleId | "team";
  readonly title: string;
  readonly note: (args: CreateCalendarArgs) => string;
}

/** Those that are built in full come first. */
const OFFERED: readonly [Offered, ...Offered[]] = [
  { id: "availability", title: "Appointments", note: (a) => `${a.slot_minutes} minutes each` },
  { id: "team", title: "People or rooms", note: () => "Each with own hours" },
  { id: "restaurant", title: "Restaurant", note: () => "Guests pick a table" },
  { id: "gym", title: "Class", note: (a) => `${a.capacity} places` },
  { id: "cinema", title: "Numbered seats", note: () => "People pick a seat" },
  { id: "parking", title: "Parking", note: (a) => `${a.capacity} spots, always open` },
];

function planOf({ floor_plan }: CreateCalendarArgs): StartingPoint["plan"] {
  if (!floor_plan) return null;
  const drawn = checkFloorPlan(toFloorPlanInput(floor_plan));
  if (!drawn.ok) throw new Error(drawn.error);
  const { width, height, items, marks } = drawn.value;
  return { width, height, marks, items: items.map((i) => ({ ...i, id: i.name })) };
}

export function startingPoints(): [StartingPoint, ...StartingPoint[]] {
  const { examples, company } = calendarGuide();
  const from = ({ id, title, note }: Offered): StartingPoint => {
    const step = (id === "team" ? company : examples.find((e) => e.example === id))?.steps[0];
    if (!step) throw new Error(`The guide has no call that builds ${id}.`);
    const args = CreateCalendarArgs.parse(step.arguments);
    return { id, title, note: note(args), args, plan: planOf(args) };
  };
  const args = { name: "", timezone: "UTC", slot_minutes: DEFAULT_SLOT_MINUTES, weekly_hours: fromWeek(DEFAULT_WEEK) };
  const [first, ...others] = OFFERED;
  return [from(first), ...others.map(from), { id: "empty", title: "Something else", note: "Set it up yourself", args, plan: null }];
}
