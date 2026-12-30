import type { ExportService } from "./export-service";

const refuse = (status: number, error: string) => Response.json({ error }, { status, headers: { "cache-control": "no-store" } });

/** The .zip for the signed-in owner: of one calendar with `?calendar=`, of all without. */
export async function handleExportRequest(req: Request, { owner, exports }: { readonly owner: string | null; readonly exports: ExportService }): Promise<Response> {
  if (owner === null) return refuse(401, "Sign in to export your calendars.");
  const taken = await exports.take(owner, new URL(req.url).searchParams.get("calendar"));
  if (!taken.ok) return refuse(422, taken.error);
  const { fileName, bytes } = taken.value;
  return new Response(new Blob([new Uint8Array(bytes)]), {
    headers: {
      "content-type": "application/zip",
      "content-length": String(bytes.length),
      "content-disposition": `attachment; filename="${fileName}"`,
      // Everybody's names are in it.
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
