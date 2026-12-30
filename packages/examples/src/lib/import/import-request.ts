import { z } from "zod";
import type { Outcome } from "../bookable-service";
import type { Difference, ImportService, ImportView, Source, Switched } from "./import-service";
import { MAX_SOURCE_BYTES, TOO_BIG } from "./read-source";
import { ChoicesSchema, type Summary, type Understanding } from "./understand";

// What the import page sends: the old calendar as a file or a link, and what to do with it. The file
// comes again with every step, so nothing of it is ever kept on the server between two of them.

const bringing = { choices: ChoicesSchema, browserZone: z.string().max(64) };
const switching = {
  importId: z.string().max(64),
  nothingChanged: z.boolean(),
  gone: z.enum(["remove", "keep"]),
  goneEach: z.record(z.string().max(64), z.enum(["remove", "keep"])),
  roomFor: ChoicesSchema.shape.roomFor.unwrap(),
  rooms: z.record(z.string().max(500), z.array(z.string().max(64)).max(300)),
  freeDays: ChoicesSchema.shape.freeDays.unwrap(),
  until: z.iso.date().nullable(),
};
const Ask = z.discriminatedUnion("do", [
  z.strictObject({ do: z.literal("preview"), ...bringing }),
  z.strictObject({ do: z.literal("create"), ...bringing }),
  z.strictObject({ do: z.literal("look"), ...switching }),
  z.strictObject({ do: z.literal("switch"), ...switching, seen: z.string().max(64), notCopied: z.number().int().min(0) }),
]);
export type ImportAsk = z.input<typeof Ask>;

export type ImportAnswer =
  | { readonly ok: false; readonly error: string }
  | { readonly ok: true; readonly did: "preview"; readonly value: { readonly state: "asks"; readonly asks: Extract<Understanding, { state: "asks" }>["asks"] } | { readonly state: "ready"; readonly summary: Summary } }
  | { readonly ok: true; readonly did: "create"; readonly value: ImportView }
  | { readonly ok: true; readonly did: "look"; readonly value: Difference }
  | { readonly ok: true; readonly did: "switch"; readonly value: Switched };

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
  if (!ask.success) return refuse(400, UNREADABLE);
  const source: Source | null = file instanceof File ? { kind: "file", bytes: new Uint8Array(await file.arrayBuffer()) } : typeof link === "string" ? { kind: "link", url: link } : null;

  const reply = <T>(outcome: Outcome<T>, value: (v: T) => ImportAnswer) => (outcome.ok ? answer(200, value(outcome.value)) : refuse(422, outcome.error));
  const a = ask.data;
  if (a.do === "look") return reply(await imports.look(owner, a.importId, { ...a, source }), (value) => ({ ok: true, did: "look", value }));
  if (a.do === "switch") return reply(await imports.switchOver(owner, a.importId, { ...a, source }), (value) => ({ ok: true, did: "switch", value }));

  if (!source) return refuse(400, "Give us a file or a link.");
  const input = { source, choices: a.choices, browserZone: knownZone(a.browserZone) ? a.browserZone : null };
  if (a.do === "create") return reply(await imports.create(owner, input), (made) => ({ ok: true, did: "create", value: made.import }));
  return reply(await imports.preview(owner, input), (u) => ({
    ok: true,
    did: "preview",
    // Without the layout: it has every booking of the old calendar in it, and the page needs none.
    value: u.state === "ready" ? { state: "ready", summary: u.summary } : u,
  }));
}

function parsed(text: unknown): unknown {
  try {
    return typeof text === "string" ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}
