import type { CreateCalendarArgs } from "@open-deltat/examples/lib/calendars-mcp";
import type { StartingPoint } from "@open-deltat/examples/lib/starting-points";
import { toWeek, weekInWords } from "@open-deltat/examples/lib/weekly-hours";

// The one message a person pastes into their agent. It has to work in whichever agent that is, and an
// agent cannot do all of it: only the person can sign in, Claude Code (2.1) sees a new server only
// after /reload-plugins, and claude.ai takes one only from its settings. So it says who does what.

export const EXAMPLE_CALENDAR = "“Consultations”, Berlin time, 30-minute slots, weekdays 9 to 5.";

/** What the agent is to do: in a few words, and as steps once it is connected. */
export interface AgentTask {
  readonly title: string;
  readonly steps: readonly string[];
}

export const createTask = (calendar: string): AgentTask => ({
  title: "Create a calendar for me on Δt.",
  steps: [`Create this calendar: ${calendar}`, "Give me its booking link."],
});

/** For the example business, where there are requests to answer. */
export const answerTask = (calendar: string): AgentTask => ({
  title: "Answer the requests on my example calendar on Δt.",
  steps: [`Show me who is waiting for an answer on “${calendar}”.`, "Say which you would approve and why. Approve or decline only what I tell you to."],
});

export const agentMessage = (mcpUrl: string, { title, steps }: AgentTask): string => `${title}

1. Connect to the MCP server at ${mcpUrl}, unless that address is connected already. No other server will do, even one called deltat.
In Claude Code, run: claude mcp add --transport http deltat ${mcpUrl}
If you cannot add a server yourself, as in Claude Desktop or claude.ai, tell me in one sentence to add that address under Customize, Connectors, Add custom connector.
2. Only I can sign in, so stop here and tell me how. In Claude Code: type /reload-plugins, then /mcp, pick deltat and sign in, then tell you to go on.
${steps.map((step, i) => `${i + 3}. ${step}`).join("\n")}`;

/** The calendar in the form, in words that lead an agent to the same create_calendar call. */
export function calendarInWords(args: CreateCalendarArgs, { id, plan }: Pick<StartingPoint, "id" | "plan">): string {
  const { capacity = 1, buffer_minutes = 0, price } = args;
  return [
    args.name.trim() ? `“${args.name.trim()}”` : "ask me for its name",
    `time zone ${args.timezone}`,
    `${args.slot_minutes}-minute slots`,
    `open ${weekInWords(toWeek(args.weekly_hours ?? {}))}`,
    args.people_or_rooms && `with ${args.people_or_rooms.map((p) => `“${p.name.trim()}”${p.weekly_hours ? ` (${weekInWords(toWeek(p.weekly_hours))})` : ""}`).join(", ")} to pick from`,
    plan ? `with the floor plan of the ${id} example in how_to_model_calendars` : capacity > 1 && `${capacity} places at the same time`,
    buffer_minutes > 0 && `${buffer_minutes} minutes kept free after each booking`,
    price && `${price.amount} ${price.currency} for one booking`,
    args.takes_meeting_requests && "I approve each booking myself",
  ]
    .filter(Boolean)
    .join(", ")
    .concat(".");
}
