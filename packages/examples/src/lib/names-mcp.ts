import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { AccountNames, MyName } from "./account-names";
import { NAME_IS_LENT } from "./name-rules";

// The tools for the short name of the signed-in person: read it, take or change it, and choose which
// calendars its page shows.

const ok = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }] });
const refused = (message: string) => ({ content: [{ type: "text" as const, text: JSON.stringify({ error: "REFUSED", message }) }], isError: true });

const describeName = (mine: MyName | null) => mine && { name: mine.name, address: mine.address, cannot_be_used: mine.offline };

export function registerNameTools(server: McpServer, names: AccountNames, account: string): void {
  const page = () => ({ calendars: names.calendars(account).map(({ record, shown }) => ({ calendar_id: record.id, name: record.name, shown })) });

  server.registerTool(
    "my_short_name",
    {
      title: "My short name",
      description:
        "Use this to see the short address of the signed-in person, such as https://club.delt.at, where people find their calendars together, and which of their calendars that page shows. short_name is null while they have none. cannot_be_used says why when we have taken it offline.",
      annotations: { readOnlyHint: true, idempotentHint: true },
      inputSchema: {},
    },
    async () => ok({ short_name: describeName(names.mine(account)), ...page() })
  );

  server.registerTool(
    "set_my_short_name",
    {
      title: "Take or change my short name",
      description: `Use this when the signed-in person wants one short address for all their calendars, or another one than they have. First come, first served, one for each account. Before you call it, tell them this, in these words: "${NAME_IS_LENT}" The page shows every calendar that is in search, and any other only after show_under_short_name. When they have a name already it is given up as soon as they get the new one: links with it stop working at once, nobody else gets it for 90 days, and in that time they can take it back. Bookings and the calendars' own booking_links stay as they are.`,
      inputSchema: { name: z.string().max(60).describe("3 to 30 characters: a to z, digits and single hyphens in between, e.g. tennis-club") },
    },
    async ({ name }) => {
      const taken = names.take(account, name);
      return taken.ok ? ok({ short_name: describeName(taken.value), ...page() }) : refused(taken.error);
    }
  );

  server.registerTool(
    "show_under_short_name",
    {
      title: "Show a calendar under my short name",
      description:
        "Use this when a calendar's owner wants it on the page of their short name, or off it again. Anybody can open that page, so it makes the calendar's name, price and free times public; do it only when the person asked for it. A calendar in search is on the page anyway, until remove_calendar_from_search. One that is not shown can still be booked with its booking_link. Only the calendar's owner can do this.",
      inputSchema: { calendar_id: z.string().max(64).describe("The calendar's id; my_short_name shows yours"), shown: z.boolean() },
    },
    async ({ calendar_id, shown }) => {
      const set = names.show(account, calendar_id, shown);
      return set.ok ? ok(page()) : refused(set.error);
    }
  );
}
