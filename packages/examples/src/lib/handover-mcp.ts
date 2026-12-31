import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { claimLink } from "./claim-link";
import { CLAIM_DAYS } from "./handover";
import type { Handovers, OfferView } from "./handover-service";

const ok = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }] });
const refused = (message: string) => ({
  content: [{ type: "text" as const, text: JSON.stringify({ error: "REFUSED", message }) }],
  isError: true,
});

const STANDS: Record<OfferView["kind"], string> = {
  none: "There is no link.",
  taken: "This person took the calendar over from somebody else. There is no link.",
  open: "The link is open: nobody has taken the calendar over yet.",
  "run out": "The link has run out. make_link makes a new one.",
  refused: "Whoever had the link said the calendar is not theirs and asked for it to be removed. Delete it, or make a link for somebody else.",
};

export function registerHandoverTool(server: McpServer, handovers: Handovers, owner: string, origin: string | null): void {
  server.registerTool(
    "give_calendar_away",
    {
      title: "Give a calendar to somebody else",
      description: `Use this when the person wants somebody else to own one of their calendars, for example one they set up for a business. make_link returns a link; whoever opens it, signs in and says yes owns the calendar from then on, with its bookings, and the person here has no access any more, which cannot be undone. The link is shown once, works once and for ${CLAIM_DAYS} days, and ends any link made before. If nothing is booked on the calendar yet, making the link closes it until the new owner opens it. Ask the person before you make one, and give the link only to them. withdraw_link ends it, and check says how it stands. Only the calendar's owner can do this.`,
      inputSchema: {
        calendar_id: z.string().max(64).describe("The calendar's id; list_my_calendars shows yours"),
        action: z.enum(["make_link", "withdraw_link", "check"]),
      },
    },
    async ({ calendar_id, action }) => {
      if (action === "make_link") {
        if (origin === null) return refused("This server does not know its own address, so it cannot make links.");
        const made = await handovers.offer(owner, calendar_id);
        if (!made.ok) return refused(made.error);
        const { code, until, closed } = made.value;
        return ok({ link: claimLink(origin, code), works_until: new Date(until).toISOString(), open_for_bookings: !closed });
      }
      if (action === "withdraw_link") {
        const withdrawn = handovers.withdraw(owner, calendar_id);
        return withdrawn.ok ? ok({ status: "No link works any more. If the calendar was closed for it, its owner opens it again on its dashboard page." }) : refused(withdrawn.error);
      }
      const state = handovers.stateOf(owner, calendar_id);
      return state.ok ? ok({ status: STANDS[state.value.kind], ...("until" in state.value && { until: new Date(state.value.until).toISOString() }) }) : refused(state.error);
    }
  );
}
