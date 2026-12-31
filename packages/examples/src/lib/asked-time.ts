// A link from the search opens an example at the time that was picked there (hrefOf in
// the search page's rows.ts). Read on the server, which sends the example with that day in it.

export interface AskedTime {
  readonly at: number;
  /** The room or screen, where an example has several. */
  readonly on: string | null;
}

/** As a page gets them from its address. */
export type SearchParams = Readonly<Record<string, string | string[] | undefined>>;

/** The examples write days as "2026-12-31", which has no room for a longer year. */
const LAST_DATE = Date.UTC(9999, 0);

export function readAskedTime({ at, on }: SearchParams): AskedTime | null {
  const asked = typeof at === "string" ? Number(at) : 0;
  return Number.isSafeInteger(asked) && asked > 0 && asked <= LAST_DATE ? { at: asked, on: typeof on === "string" ? on : null } : null;
}

/** The slot that was asked for while it is among these, else the first. */
export const askedOrFirst = <T extends { readonly start: number }>(slots: readonly T[], asked: AskedTime | null): T | null =>
  slots.find((s) => s.start === asked?.at) ?? slots[0] ?? null;
