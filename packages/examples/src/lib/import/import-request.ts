import { z } from "zod";
import type { Outcome } from "../bookable-service";
import { StartSchema, type Difference, type ImportService, type ImportView, type Source } from "./import-service";
import { MAX_SOURCE_BYTES, TOO_BIG } from "./read-source";
import { ChoicesSchema, type Summary, type Understanding } from "./understand";

// What the import page sends: the old calendar as a file or a link, and what to do with it. The file
// comes again with every step, so nothing of it is ever kept on the server between two of them.

const Ask = z.discriminatedUnion("do", [
  z.strictObject({ do: z.literal("preview"), choices: ChoicesSchema, browserZone: z.string().max(64) }),
  z.strictObject({ do: z.literal("create"), choices: ChoicesSchema, browserZone: z.string().max(64), start: StartSchema }),
  z.strictObject({ do: z.literal("refresh"), importId: z.string().max(64), gone: z.enum(["remove", "keep"]), apply: z.boolean() }),
]);
export type ImportAsk = z.input<typeof Ask>;

export type ImportAnswer =
  | { readonly ok: false; readonly error: string }
  | { readonly ok: true; readonly did: "preview"; readonly value: { readonly state: "asks"; readonly asks: Extract<Understanding, { state: "asks" }>["asks"]; readonly table: Summary["table"] } | { readonly state: "ready"; readonly summary: Summary } }
  | { readonly ok: true; readonly did: "create"; readonly value: ImportView }
  | { readonly ok: true; readonly did: "refresh"; readonly value: Difference };

/** Room for the choices and the wrapping around the file. */
const MAX_BODY_BYTES = MAX_SOURCE_BYTES + 100_000;
const UNREADABLE = "That could not be read. Reload the page and try again.";

const answer = (status: number, body: ImportAnswer) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
const refuse = (status: number, error: string) => answer(status, { ok: false, error });

export async function handleImportRequest(req: Request, { owner, imports, knownZone }: { owner: string | null; imports: ImportService; knownZone: (zone: string) => boolean }): Promise<Response> {
  if (owner === null) return refuse(401, "Sign in again, then try once more.");
  const length = Number(req.headers.get("content-length") ?? Number.NaN);
  if (!Number.isFinite(length)) return refuse(411, UNREADABLE);
  if (length > MAX_BODY_BYTES) return refuse(413, TOO_BIG);

  const form = await req.formData().catch(() => null);
  const [asked, file, link] = [form?.get("ask"), form?.get("file"), form?.get("link")];
  const ask = Ask.safeParse(parsed(asked));
  if (!ask.success) return refuse(400, ask.error.issues.find((i) => i.path[0] === "start")?.message ?? UNREADABLE);
  const source: Source | null = file instanceof File ? { kind: "file", bytes: new Uint8Array(await file.arrayBuffer()) } : typeof link === "string" ? { kind: "link", url: link } : null;
  if (!source) return refuse(400, "Give us a file or a link.");

  const reply = <T>(outcome: Outcome<T>, value: (v: T) => ImportAnswer) => (outcome.ok ? answer(200, value(outcome.value)) : refuse(422, outcome.error));
  const a = ask.data;
  switch (a.do) {
    case "preview":
      return reply(await imports.preview(owner, { source, choices: a.choices, browserZone: knownZone(a.browserZone) ? a.browserZone : null }), (u) => ({
        ok: true,
        did: "preview",
        // Without the layout: it has every booking of the old calendar in it, and the page needs none.
        value: u.state === "ready" ? { state: "ready", summary: u.summary } : u,
      }));
    case "create":
      return reply(await imports.create(owner, { source, choices: a.choices, browserZone: knownZone(a.browserZone) ? a.browserZone : null, start: a.start }), (made) => ({ ok: true, did: "create", value: made.import }));
    case "refresh":
      return reply(await imports.refresh(owner, a.importId, { source, gone: a.gone, apply: a.apply }), (value) => ({ ok: true, did: "refresh", value }));
  }
}

function parsed(text: unknown): unknown {
  try {
    return typeof text === "string" ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}
