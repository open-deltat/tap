import { readFile } from "node:fs/promises";

export const dynamic = "force-dynamic";

/** Which build answers. `next dev` has none, and then no page is ever old. */
const build = readFile(".next/BUILD_ID", "utf8").catch(() => "");

export async function GET(): Promise<Response> {
  return new Response(await build, { headers: { "Cache-Control": "no-store" } });
}
