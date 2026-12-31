import { getSessionPrincipal } from "@open-deltat/examples/lib/auth-session";
import { handleExportRequest } from "@open-deltat/examples/lib/export/export-request";
import { exports } from "@open-deltat/examples/lib/export/exports-live";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
  return handleExportRequest(req, { owner: (await getSessionPrincipal())?.principalId ?? null, exports });
}
