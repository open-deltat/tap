/** By how much each number changed. What is only in one of the two is new or gone, and not a change. */
export function changesBetween(before: ReadonlyMap<string, number>, after: ReadonlyMap<string, number>): Map<string, number> {
  const by = new Map<string, number>();
  for (const [key, now] of after) {
    const then = before.get(key);
    if (then !== undefined && then !== now) by.set(key, now - then);
  }
  return by;
}

/**
 * One line about it, with the names as a visitor reads them: "Just taken: D4". `isHeld` says of what
 * is no longer free that it may be again in a moment: somebody has it in their hand.
 */
export function newsOf(by: ReadonlyMap<string, number>, nameOf: (key: string) => string, isHeld: (key: string) => boolean = () => false): string | null {
  const names = (keys: readonly string[]) => (keys.length > 2 ? `${nameOf(keys[0])} and ${keys.length - 1} more` : keys.map(nameOf).join(" and "));
  const gone = [...by].filter(([, n]) => n < 0).map(([key]) => key);
  const taken = gone.filter((key) => !isHeld(key));
  const freed = [...by].filter(([, n]) => n > 0).map(([key]) => key);
  if (taken.length > 0) return `Just taken: ${names(taken)}`;
  if (gone.length > 0) return `Somebody is booking ${names(gone)}`;
  if (freed.length > 0) return `Free again: ${names(freed)}`;
  return null;
}
