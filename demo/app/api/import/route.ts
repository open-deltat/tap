import { getSessionPrincipal } from "@open-deltat/examples/lib/auth-session";
import { handleImportRequest } from "@open-deltat/examples/lib/import/import-request";
import { imports } from "@open-deltat/examples/lib/import/imports-live";
import { isPlace } from "@open-deltat/examples/lib/import/source";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * A route and not a server action, because actions take at most 1 MB and an exported calendar can be
 * larger. The session cookie is SameSite=Lax, so another site cannot post here as the signed-in owner.
 */
export async function POST(req: Request): Promise<Response> {
  return handleImportRequest(req, { owner: (await getSessionPrincipal())?.principalId ?? null, imports, knownZone: isPlace });
}
