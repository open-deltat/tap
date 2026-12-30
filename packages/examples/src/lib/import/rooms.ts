import type { LabelKind, SourceEntry } from "./source";

// One booking can take several rooms, and most systems write them into one cell: "Court 1, Court 2".
// The same cell can be the name of one room: "Meeting room, 2nd floor". Where the other bookings of
// the file don't settle it, the owner is asked, because a room left out would be sold again.

export const sameName = (name: string): string => name.toLocaleLowerCase("en");

/** What the owner said about a cell. */
export type Together = Readonly<Record<string, "one" | "several">>;

export interface SharedCell {
  readonly cell: string;
  /** The rooms it would be. */
  readonly parts: readonly string[];
}

const LISTS = [",", ";", "|"];
const JOINS = ["&", "+", "/", " and ", " AND ", " und ", " UND ", " et ", " y ", " e "];
const RANGES = ["-", "–"];

const hasDigit = (text: string): boolean => [...text].some((c) => c >= "0" && c <= "9");
const isNumber = (text: string): boolean => text !== "" && [...text].every((c) => c >= "0" && c <= "9");

/** "Court 1, 2" is Court 1 and Court 2. */
function partsOf(cell: string, separators: readonly string[]): string[] {
  const pieces = separators.reduce((text, s) => text.replaceAll(s, "\n"), cell).split("\n").map((p) => p.trim()).filter(Boolean);
  return pieces.reduce<string[]>((parts, piece) => {
    const before = parts.at(-1) ?? "";
    const space = before.lastIndexOf(" ");
    return [...parts, isNumber(piece) && space > 0 && isNumber(before.slice(space + 1)) ? `${before.slice(0, space)} ${piece}` : piece];
  }, []);
}

export interface Told {
  /** With every cell that surely is several rooms taken apart. */
  readonly entries: readonly SourceEntry[];
  readonly unclear: readonly SharedCell[];
}

export interface TellOptions {
  readonly together: Together;
  /** Whether a list in a cell is asked about even if none of its parts is a room elsewhere. Only a table's column of rooms is written that loosely. */
  readonly loose: boolean;
  /** Rooms known from before. */
  readonly known?: readonly string[];
}

export function tellRooms(entries: readonly SourceEntry[], kind: LabelKind, { together, loose, known = [] }: TellOptions): Told {
  const cells = [...new Set(entries.flatMap((e) => e.labels[kind] ?? []))];
  const names = new Map([...known, ...cells].map((name) => [sameName(name), name]));
  /** The room as it is written elsewhere: "Courts 1 and 2" are Court 1 and Court 2. */
  const elsewhere = (part: string): string | undefined => names.get(sameName(part)) ?? names.get(sameName(part.replace("s ", " ")));

  const unclear: SharedCell[] = [];
  const roomsIn = new Map(
    cells.map((cell): [string, readonly string[]] => {
      const listed = partsOf(cell, [...LISTS, ...JOINS]);
      const ranged = partsOf(cell, RANGES);
      const written = listed.length > 1 ? listed : ranged.some((p) => elsewhere(p) !== undefined) ? ranged : [];
      if (written.length < 2 || together[cell] === "one") return [cell, [cell]];
      const parts = [...new Set(written.map((p) => elsewhere(p) ?? p))];
      const found = written.filter((p) => elsewhere(p) !== undefined).length;
      if (together[cell] === "several" || found === written.length) return [cell, parts];
      const looksLikeSeveral = LISTS.some((s) => cell.includes(s)) || written.every(hasDigit);
      if (found > 0 || (loose && looksLikeSeveral)) unclear.push({ cell, parts });
      return [cell, [cell]];
    })
  );
  if ([...roomsIn].every(([cell, rooms]) => rooms.length === 1 && rooms[0] === cell)) return { entries, unclear };
  return {
    entries: entries.map((e) => {
      const labels = e.labels[kind];
      return labels ? { ...e, labels: { ...e.labels, [kind]: [...new Set(labels.flatMap((cell) => roomsIn.get(cell) ?? [cell]))] } } : e;
    }),
    unclear,
  };
}
