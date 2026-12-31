// What a visitor picked on an example is in its address, so that a link or a reload shows the same.
// The names are those of the booking pages and of the links from the search (hrefOf in rows.ts).
// The table or seat picked is not in there: it is held, and opening a link should not take it from others.

export interface Asked {
  /** When it begins. */
  readonly at: number | null;
  /** When it ends, where the visitor decides that. */
  readonly until: number | null;
  /** The room, screen or zone, where an example has several. */
  readonly on: string | null;
  readonly people: number | null;
  readonly minutes: number | null;
}

/** As a page gets them from its address. */
export type SearchParams = Readonly<Record<string, string | string[] | undefined>>;

/** The examples write days as "2026-12-31", which has no room for a longer year. */
const LAST_DATE = Date.UTC(9999, 0);

function whole(value: string | string[] | undefined): number | null {
  const n = typeof value === "string" ? Number(value) : 0;
  return Number.isSafeInteger(n) && n > 0 && n <= LAST_DATE ? n : null;
}

/** Anything somebody made up is left out. Whether it exists on the page is for the page to check. */
export function readAsked({ at, until, on, people, minutes }: SearchParams): Asked {
  return { at: whole(at), until: whole(until), on: typeof on === "string" && on !== "" ? on : null, people: whole(people), minutes: whole(minutes) };
}

const NAMES = ["at", "until", "on", "people", "minutes"] as const satisfies readonly (keyof Asked)[];

/** The part of an address after the path, with what was picked in place of what was, and all else kept. */
export function withAsked(search: string, picked: Partial<Asked>): string {
  const params = new URLSearchParams(search);
  for (const name of NAMES) {
    const value = picked[name] ?? null;
    if (value === null) params.delete(name);
    else params.set(name, String(value));
  }
  return params.size > 0 ? `?${params}` : "";
}
