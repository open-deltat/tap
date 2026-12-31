import type { ImportAnswer, ImportAsk } from "@open-deltat/examples/lib/import/import-request";

/** The old calendar, as the owner gave it to this page, or the made-up one. It is sent along with every step. */
export type OldCalendar = { readonly kind: "file" | "example"; readonly file: File } | { readonly kind: "link"; readonly url: string };

/** .json because Safari unpacks a downloaded .zip by itself, and an export of ours has one that can be given alone. */
export const FILE_TYPES = ".ics,.ical,.csv,.zip,.json,text/calendar,text/csv,application/zip,application/json";

type Did = Extract<ImportAnswer, { ok: true }>["did"];
type Answer<D extends Did> = { readonly ok: false; readonly error: string } | Extract<ImportAnswer, { ok: true; did: D }>;

export const NO_ANSWER = "We could not reach the server. Check your connection and try again.";

/** `from` is null where the server reads the link it knows, or nothing newer. */
export async function send<D extends Did>(from: OldCalendar | null, ask: ImportAsk & { do: D }): Promise<Answer<D>> {
  const body = new FormData();
  body.set("ask", JSON.stringify(ask));
  if (from?.kind === "link") body.set("link", from.url);
  else if (from) body.set("file", from.file);
  try {
    const answer = (await (await fetch("/api/import", { method: "POST", body })).json()) as ImportAnswer;
    if (!answer.ok) return answer;
    return answer.did === ask.do ? (answer as Answer<D>) : { ok: false, error: NO_ANSWER };
  } catch {
    return { ok: false, error: NO_ANSWER };
  }
}

export const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
