import { publishedListings } from "@open-deltat/examples/lib/network-live";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** This server's listings, signed, for other servers' searches (network-listing.ts). */
export async function GET(): Promise<Response> {
  const document = publishedListings();
  if (!document) return new Response("This server has no public address.", { status: 404 });
  return document.then(
    (text) => new Response(text, { headers: { "content-type": "application/json", "cache-control": "public, max-age=60", "access-control-allow-origin": "*" } }),
    (err: unknown) => {
      console.error("listings could not be made:", err);
      return new Response("The listings cannot be read just now.", { status: 503, headers: { "retry-after": "60" } });
    }
  );
}
