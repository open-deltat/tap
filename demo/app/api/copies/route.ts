import type { NextRequest } from "next/server";
import { networkCopies } from "@open-deltat/examples/lib/network-live";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * What this server's search knows from others, for anybody who wants to check it: which servers it
 * reads, and with ?server=<address> the listings it shows from there, as their owner signed them.
 */
export function GET(req: NextRequest): Response {
  const asked = req.nextUrl.searchParams.get("server");
  const states = networkCopies().states();
  if (asked === null) {
    return Response.json(states.map(({ address, name, shown, withheld, readAt, trouble }) => ({ address, name, shown: shown.length, withheld, readAt, trouble })));
  }
  const state = states.find(({ address }) => address === asked);
  return state ? Response.json({ address: state.address, readAt: state.readAt, listings: state.shown.map((copy) => copy.signed) }) : Response.json({ error: "This search does not read that server." }, { status: 404 });
}
