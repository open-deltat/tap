// A link from the search opens an example at the time that was picked there (hrefOf in
// the search page's rows.ts). Read once an example has its calendars, and not in its first render:
// a link inside the site draws the page before the address in the browser is the new one.

export interface AskedTime {
  readonly at: number;
  /** The room or screen, where an example has several. */
  readonly on: string | null;
}

export function readAskedTime(search: string): AskedTime | null {
  const params = new URLSearchParams(search);
  const at = Number(params.get("at"));
  return Number.isSafeInteger(at) && at > 0 ? { at, on: params.get("on") } : null;
}

export const askedTime = (): AskedTime | null => (typeof window === "undefined" ? null : readAskedTime(window.location.search));

/** The slot that was asked for while it is among these, else the first. */
export const askedOrFirst = <T extends { readonly start: number }>(slots: readonly T[], asked: AskedTime | null): T | null =>
  slots.find((s) => s.start === asked?.at) ?? slots[0] ?? null;
