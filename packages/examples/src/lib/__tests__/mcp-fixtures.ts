import { afterEach } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { VerifiedPrincipal } from "@open-deltat/mcp";
import { searchCalendars } from "../calendar-search";
import { createDirectBookings } from "../direct-booking";
import { createHandovers } from "../handover-service";
import { createHoldBudget } from "../hold-budget";
import { handleMcpRequest, type McpEndpointDeps } from "../mcp-endpoint";
import { createRateLimiter } from "../rate-limit";
import { ANNA, BEN, OWNER, annaContact } from "./meeting-fixtures";
import { BOOKING_BASE, STRANGER, setupPasses } from "./pass-fixtures";

// The hosted endpoint as Claude meets it: the MCP SDK's own HTTP client against the handler served
// over real HTTP. Token verification is faked (the OidcAdapter has its own tests); everything past
// it is the production path.

export const METADATA_URL = "https://delt.at/.well-known/oauth-protected-resource/mcp";
const signedIn = (sub: string, principalId: string): VerifiedPrincipal => ({ principalId, tenant: "public", scopes: [], iss: "https://issuer.test", sub });
const principals: Record<string, VerifiedPrincipal> = {
  anna: signedIn("anna", ANNA),
  ben: signedIn("ben", BEN),
  owner: signedIn("owner", OWNER),
  nameless: signedIn("nameless", "https://issuer.test#nameless"),
  stranger: signedIn("stranger", STRANGER),
};

export function endpoint(overrides: Partial<McpEndpointDeps> = {}, anybodySignsUp = false) {
  const meetings = setupPasses();
  const deps: McpEndpointDeps = {
    verify: async (token) => principals[token] ?? null,
    resourceMetadataUrl: METADATA_URL,
    service: meetings.service,
    passes: meetings.passes,
    calendars: meetings.calendars,
    imports: meetings.imports,
    exports: meetings.exports,
    handovers: createHandovers({
      dt: meetings.dt,
      registry: meetings.registry,
      details: meetings.details,
      purchases: { forCalendar: () => [], forBooking: () => undefined },
      noRoomFor: meetings.calendars.noRoomFor,
      isImporting: meetings.imports.isBusy,
      revokePasses: meetings.passes.revokeAllOn,
      now: () => meetings.clock.now,
    }),
    calendarOf: (id) => meetings.registry.get(id),
    searchFor: () => (input) => searchCalendars({ dt: meetings.dt, registry: meetings.registry, now: () => meetings.clock.now }, input),
    direct: createDirectBookings({
      dt: meetings.dt,
      registry: meetings.registry,
      openHolds: meetings.openHolds,
      requests: meetings.requests,
      details: meetings.details,
      payments: { ...meetings.payments, start: async () => ({ ok: false, error: "Nobody takes cards here." }) },
      meetings: meetings.service,
      cancelling: meetings.cancelling,
      notify: async (n) => void meetings.notices.push(n),
      mail: meetings.mail,
      holdBudget: createHoldBudget({ anybodySignsUp: () => anybodySignsUp }),
      bookingBase: BOOKING_BASE,
      now: () => meetings.clock.now,
    }),
    bookingBase: BOOKING_BASE,
    contactFor: async (_token, principal) => (principal.sub === "anna" ? annaContact : null),
    limiter: createRateLimiter({ limit: 1_000, windowMs: 60_000 }),
    ...overrides,
  };
  return { deps, meetings };
}

const servers: { stop: (force?: boolean) => void }[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.stop(true);
});

/** Serve the handler and connect an MCP client with `token`, the way a signed-in Claude would. */
export async function connect(deps: McpEndpointDeps, token: string) {
  const server = Bun.serve({ port: 0, fetch: (req) => handleMcpRequest(req, deps) });
  servers.push(server);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`http://localhost:${server.port}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    })
  );
  return client;
}

export const call = async (client: Client, name: string, args: Record<string, unknown>) => {
  const result = await client.callTool({ name, arguments: args });
  const content = result.content as { type: string; text: string }[];
  return { isError: result.isError === true, body: JSON.parse(content[0]?.text ?? "null") as Record<string, unknown> };
};
