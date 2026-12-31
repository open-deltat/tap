// Where a party sits, on a real floor plan and in the example restaurant. Without imports, so that any
// page can ask.

export interface Seats {
  readonly people: number;
}

export const seatsAt = (tables: readonly Seats[]): number => tables.reduce((sum, t) => sum + t.people, 0);

/**
 * Where a party sits: the smallest table that is large enough, and otherwise the fewest that do together,
 * at `most` that many. Null when even those are too few. Of equal ones the first given is taken.
 */
export function tablesFor<T extends Seats>(people: number, free: readonly T[], most: number): readonly T[] | null {
  const left = free.toSorted((a, b) => a.people - b.people);
  const group: T[] = [];
  let missing = people;
  while (group.length < most) {
    const enough = left.find((t) => t.people >= missing);
    if (enough) return [...group, enough];
    const largest = left.find((t) => t.people === left.at(-1)?.people);
    if (!largest) return null;
    left.splice(left.indexOf(largest), 1);
    group.push(largest);
    missing -= largest.people;
  }
  return null;
}

/** The most people `tablesFor` finds room for. */
export const largestParty = (free: readonly Seats[], most: number): number => seatsAt(free.toSorted((a, b) => b.people - a.people).slice(0, most));
