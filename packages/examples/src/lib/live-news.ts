/** By how much each number changed. What is only in one of the two is new or gone, and not a change. */
export function changesBetween(before: ReadonlyMap<string, number>, after: ReadonlyMap<string, number>): Map<string, number> {
  const by = new Map<string, number>();
  for (const [key, now] of after) {
    const then = before.get(key);
    if (then !== undefined && then !== now) by.set(key, now - then);
  }
  return by;
}

/** One line about it, with the names as a visitor reads them: "D4 was just taken". */
export function newsOf(by: ReadonlyMap<string, number>, nameOf: (key: string) => string): string | null {
  const names = (keys: readonly string[]) => (keys.length > 2 ? `${nameOf(keys[0])} and ${keys.length - 1} more` : keys.map(nameOf).join(" and "));
  const taken = [...by].filter(([, n]) => n < 0).map(([key]) => key);
  const freed = [...by].filter(([, n]) => n > 0).map(([key]) => key);
  if (taken.length > 0) return `${names(taken)} ${taken.length > 1 ? "were" : "was"} just taken`;
  if (freed.length > 0) return `${names(freed)} ${freed.length > 1 ? "are" : "is"} free again`;
  return null;
}
