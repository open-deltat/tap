import { nameOf, type LabelKind, type SourceEntry } from "./source";

// Which rooms a booking takes. Most systems write several into one cell, each in its own way: "Court 1,
// Court 2", "Courts 1-3", "All courts". The same cell can be the name of one room: "Meeting room, 2nd
// floor". Only a cell that is one known room, or a list of them, is read without asking. A room left out
// would be sold again, and a room made up out of such a cell would leave the real ones free.

export const sameName = (name: string): string => name.toLocaleLowerCase("en");

/** What the owner said about a cell: it is one room of that name, no particular one, or these rooms. */
export type Together = Readonly<Record<string, "one" | "any" | readonly string[]>>;

export interface SharedCell {
  readonly cell: string;
  /** The rooms it could be, each a way to read it. None where it names no room. */
  readonly offers: readonly (readonly string[])[];
}

/** Between two things. A comma or a new line also stands inside an address, and between somebody's names. */
const BETWEEN = [";", "|", "&", "+", "/", " and ", " und ", " et ", " y ", " e ", " en "];
const LISTS = [",", "\n", ...BETWEEN];
const DASHES = ["-", "–", "—"];
const RANGE_WORDS = [" to ", " bis ", " through ", " thru ", " à ", " tot "];
/** A cell with one of these words is for every room there is. */
const ALL = ["all", "alle", "both", "beide", "beiden", "entire", "whole", "every", "gesamte", "gesamter", "gesamtes", "ganze", "ganzer", "ganzes", "komplett", "sämtliche", "tous", "toutes", "todas", "todos", "tutti", "tutte"];
/** A cell that is nothing but one of these names none. */
const ANY = ["any", "anyone", "anybody", "anywhere", "either", "no preference", "first available", "unassigned", "none", "na", "tba", "tbc", "tbd", "unknown", "various", "egal", "beliebig", "keine", "keiner", "kein", "offen", "nicht zugewiesen", "noch offen", "wer frei ist", "peu importe", "cualquiera", "qualsiasi"];
/** What a room is called where there is only one of them. English and most others just drop the s. */
const PLURALS: Readonly<Record<string, string>> = { plätze: "Platz", räume: "Raum", säle: "Saal", hallen: "Halle", tische: "Tisch", bahnen: "Bahn", felder: "Feld", studios: "Studio", mesas: "Mesa" };

const isDigit = (c: string): boolean => c >= "0" && c <= "9";
const isLetter = (c: string): boolean => c.toLowerCase() !== c.toUpperCase();
/** In small letters, with a single space for everything between them. */
const wordsOf = (text: string): string[] => [...sameName(text)].map((c) => (isDigit(c) || isLetter(c) ? c : " ")).join("").split(" ").filter(Boolean);
const MOST_IN_A_RANGE = 50;

/** What tells it from the next one: the 12 of "Court 12", the B of "Studio B". */
interface Counted {
  readonly name: string;
  readonly mark: string;
}
function counted(text: string): Counted | null {
  const digits = text.slice([...text].findLastIndex((c) => !isDigit(c)) + 1);
  const last = text.at(-1) ?? "";
  const mark = digits !== "" ? digits : last >= "A" && last <= "Z" && [undefined, " "].includes(text.at(-2)) ? last : "";
  return mark === "" ? null : { name: text.slice(0, text.length - mark.length).trim(), mark };
}
const isMark = (text: string): boolean => counted(text)?.name === "";

const singular = (name: string): string => PLURALS[sameName(name)] ?? (name.length > 3 && sameName(name).endsWith("s") ? name.slice(0, -1) : name);
const called = ({ name, mark }: Counted): string => `${name} ${mark}`.trim();

/** "Courts 1-3" and "Court 1 to Court 3" as every room from the first to the last. */
function rangeOf(piece: string): { readonly all: readonly string[]; readonly ends: readonly string[] | null } | null {
  for (const joint of [...RANGE_WORDS, ...DASHES]) {
    const [from, to, more] = piece.split(joint).map((p) => p.trim());
    const [first, last] = [counted(from ?? ""), counted(to ?? "")];
    if (!first || !last || more !== undefined || (last.name !== "" && singular(last.name) !== singular(first.name))) continue;
    const areNumbers = [first, last].every(({ mark }) => isDigit(mark));
    if (!areNumbers && [first, last].some(({ mark }) => isDigit(mark))) continue;
    // Room 1-02 is a floor and a door.
    if (last.mark.startsWith("0") && !first.mark.startsWith("0")) continue;
    const [low, high] = areNumbers ? [Number(first.mark), Number(last.mark)] : [first.mark.charCodeAt(0), last.mark.charCodeAt(0)];
    if (high <= low || high - low >= MOST_IN_A_RANGE) continue;
    const named = (n: number) => called({ name: first.name, mark: areNumbers ? String(n) : String.fromCharCode(n) });
    return { all: Array.from({ length: high - low + 1 }, (_, i) => named(low + i)), ends: last.name === "" ? null : [named(low), named(high)] };
  }
  return null;
}

/** Without a bracket whose other half is in the next piece. */
function tidy(piece: string): string {
  const text = piece.trim();
  if (text.split("(").length === text.split(")").length) return text;
  return (text.startsWith("(") ? text.slice(1) : text.endsWith("(") || text.endsWith(")") ? text.slice(0, -1) : text).trim();
}

const splitAt = (text: string, separators: readonly string[]): string[] => {
  const small = sameName(text);
  const cut = separators.flatMap((s) => {
    const found: { from: number; to: number }[] = [];
    for (let at = small.indexOf(s); at >= 0; at = small.indexOf(s, at + s.length)) found.push({ from: at, to: at + s.length });
    return found;
  }).sort((a, b) => a.from - b.from);
  return [...cut, { from: text.length, to: text.length }].map(({ from }, i) => tidy(text.slice(cut[i - 1]?.to ?? 0, from))).filter(Boolean);
};

/** "Court 1, 2" is Court 1 and Court 2. */
const withNames = (pieces: readonly string[]): string[] =>
  pieces.reduce<string[]>((parts, piece) => {
    const last = parts.at(-1) ?? "";
    const before = counted(rangeOf(last)?.all.at(-1) ?? last);
    const isBare = isMark(piece) || counted(rangeOf(piece)?.all[0] ?? "")?.name === "";
    return [...parts, isBare && before && before.name !== "" ? `${before.name} ${piece}` : piece];
  }, []);

export interface Told {
  /** With every cell that surely is several rooms taken apart. */
  readonly entries: readonly SourceEntry[];
  readonly unclear: readonly SharedCell[];
}

export interface TellOptions {
  readonly together: Together;
  /** Rooms known from before. */
  readonly known?: readonly string[];
}

const saysAll = (cell: string): boolean => wordsOf(cell).some((w) => ALL.includes(w));
const saysNone = (cell: string): boolean => ANY.includes(wordsOf(cell).join(" ")) || wordsOf(cell).length === 0 || ["n/a", "n.a."].includes(sameName(cell));
const isSeveral = (cell: string): boolean => saysAll(cell) || splitAt(cell, LISTS).length > 1 || rangeOf(cell) !== null;

/** Whether it can only be the name of one room, whichever others there are. */
export const namesOneRoom = (cell: string): boolean => !isSeveral(cell) && !saysNone(cell);

/** Where an entry can name a room beside the one it is told apart by. */
export const NAMED_IN = ["room", "place"] as const;

/** Whether "both courts" can be about these rooms at all. "All Saints, 4 High Street" is where somebody lives. */
function isAboutAll(cell: string, rooms: readonly string[]): boolean {
  const rest = wordsOf(cell).filter((w) => !ALL.includes(w) && !isMark(w));
  const usual = new Set(rooms.map((r) => sameName(counted(r)?.name ?? r)));
  return rest.length < 2 || usual.has(sameName(singular(rest.join(" "))));
}

/**
 * A tournament in the calendar of Court 1 that is for Court 1 and Court 2 takes both, although it is
 * not in the other calendar. `rooms` are those that come over, told apart by `by`. Only a cell that is
 * exactly some of them counts. What could be one of them is `unclear`, and anything else is no room here.
 */
export function alsoTaken(entries: readonly SourceEntry[], by: LabelKind, { together, rooms }: { readonly together: Together; readonly rooms: readonly string[] }): Told {
  const names = new Map(rooms.map((r) => [sameName(r), r]));
  const ownOf = (e: SourceEntry): Set<string> => new Set(e.labels[by]?.map(sameName));
  const more = entries.map(() => new Set<string>());
  const unclear: SharedCell[] = [];
  for (const kind of NAMED_IN) {
    if (kind === by) continue;
    const told = tellRooms(entries, kind, { together, known: rooms });
    told.entries.forEach((e, i) => e.labels[kind]?.forEach((cell) => names.has(sameName(cell)) && more[i]?.add(sameName(cell))));
    const cells = Map.groupBy(entries.flatMap((entry) => (entry.labels[kind] ?? []).map((cell) => ({ cell, own: ownOf(entry) }))), (c) => c.cell);
    for (const { cell, offers } of told.unclear) {
      if (kind === "place" && saysAll(cell) && !isAboutAll(cell, rooms)) continue;
      const here = offers.map((offer) => offer.filter((room) => names.has(sameName(room)))).filter((offer) => offer.length > 0);
      const isElsewhere = here.flat().some((room) => cells.get(cell)?.some(({ own }) => !own.has(sameName(room))));
      if (isElsewhere) unclear.push({ cell, offers: [...new Map(here.map((offer) => [offer.join("\n"), offer])).values()] });
    }
  }
  // The other calendar can have the same entry itself, and then it is taken once.
  const at = (room: string, who: string, { start, end }: SourceEntry) => JSON.stringify([room, who, start, end]);
  const there = new Set(entries.flatMap((e) => [...ownOf(e)].flatMap((room) => [at(room, e.uid, e), at(room, nameOf(e), e)])));
  return {
    entries: entries.map((e, i) => {
      const own = ownOf(e);
      const added = [...(more[i] ?? [])].filter((room) => !own.has(room) && !there.has(at(room, e.uid, e)) && !there.has(at(room, nameOf(e), e)));
      return added.length === 0 ? e : { ...e, labels: { ...e.labels, [by]: [...(e.labels[by] ?? []), ...added.map((room) => names.get(room) ?? room)] } };
    }),
    unclear,
  };
}

/** Whether a cell with things we know nothing of still is a list of them. The name of a whole calendar is not, and neither is a web address. */
const listsThings = (cell: string, kind: LabelKind): boolean => kind !== "calendar" && !cell.includes("://") && (kind === "room" || splitAt(cell, BETWEEN).length > 1);

/** "C" and "Ct" are short for "Court": some of its letters in their order, from the first. */
function isShortFor(short: string, long: string): boolean {
  const [few, all] = [wordsOf(short).join(""), wordsOf(long).join("")];
  const next = [...few].reduce((at, c) => (at < 0 ? at : all.indexOf(c, at) + 1 || -1), 0);
  return few !== "" && few.length < all.length && few[0] === all[0] && next > 0;
}

export function tellRooms(entries: readonly SourceEntry[], kind: LabelKind, { together, known = [] }: TellOptions): Told {
  const cells = [...new Set(entries.flatMap((e) => e.labels[kind] ?? []))];
  const from = new Set(known.map(sameName));
  /** Beside Court 1 and Court 2, a cell that says 2 is one of them. */
  const marks = new Set(cells.flatMap((c) => (isMark(c) || isSeveral(c) ? [] : (counted(c)?.mark ?? []))));
  const isShared = (cell: string) => isSeveral(cell) || saysNone(cell) || (isMark(cell) && marks.has(cell));

  /** The rooms that are named by themselves somewhere, from the shortest name to the longest. */
  const alone = [...new Set([...known, ...cells.filter((c) => together[c] === "one" || !isShared(c))])].sort((a, b) => a.length - b.length);
  const byWords = new Map<string, string>();
  /** The rooms a cell has in it with more around them. By their words, since a file can name thousands of places. */
  const within = (cell: string): string[] => {
    const words = wordsOf(cell);
    const runs = words.flatMap((_, i) => words.slice(i).map((__, n) => words.slice(i, i + n + 1).join(" ")));
    return [...new Set(runs.flatMap((run) => byWords.get(run) ?? []))].filter((room) => sameName(room) !== sameName(cell));
  };
  /** Without those that are another one with something added: "Court 1 (members)". */
  const rooms: string[] = [];
  for (const cell of alone) {
    if (!from.has(sameName(cell)) && together[cell] !== "one" && within(cell).length > 0) continue;
    rooms.push(cell);
    byWords.set(wordsOf(cell).join(" "), cell);
  }
  rooms.sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  const names = new Map(rooms.map((name) => [sameName(name), name]));
  /** The room as it is written elsewhere: "Courts 1 and 2" are Court 1 and Court 2. */
  const elsewhere = (part: string): string | undefined => {
    const one = counted(part);
    return names.get(sameName(part)) ?? (one ? names.get(sameName(called({ ...one, name: singular(one.name) }))) : undefined);
  };
  /** The only room this can be: "2" and "Ct 2" are Court 2, and "Court 4" is "Court 4 (indoor)". Good enough to offer, not to decide. */
  const nearly = (part: string): string | undefined => {
    const words = wordsOf(part);
    const one = counted(part);
    const isLike = (room: string): boolean => {
      const other = counted(room);
      if (one && other?.mark === one.mark && (one.name === "" || isShortFor(one.name, other.name))) return true;
      return words.length > 1 && words.every((w, i) => wordsOf(room)[i] === w);
    };
    const [found, more] = rooms.filter((r) => sameName(r) !== sameName(part) && isLike(r));
    return more === undefined ? found : undefined;
  };
  /** What the numbered rooms are called where they stand alone. "Pilates 1" has its s for good. */
  const usual = new Set(rooms.flatMap((r) => sameName(counted(r)?.name ?? "") || []));
  const asWritten = (parts: readonly string[]): string[] => {
    const one = (part: string) => {
      const c = parts.length > 1 ? counted(part) : null;
      return c && c.name !== "" && !usual.has(sameName(c.name)) ? called({ ...c, name: singular(c.name) }) : part;
    };
    return [...new Set(parts.map((p) => elsewhere(p) ?? nearly(one(p)) ?? one(p)))];
  };

  const read = (cell: string): { readonly rooms: readonly string[]; readonly asks: SharedCell | null } => {
    const said = together[cell];
    if (said === "any") return { rooms: [], asks: null };
    if (said === "one" || (said === undefined && names.has(sameName(cell)))) return { rooms: [cell], asks: null };
    if (said !== undefined) return { rooms: said, asks: null };
    const ask = (...offers: (readonly string[])[]) => ({ rooms: [cell], asks: { cell, offers: [...new Map(offers.filter((o) => o.length > 0).map((o) => [o.join("\n"), o])).values()] } });

    if (saysNone(cell)) return ask();
    if (isMark(cell)) return ask([nearly(cell) ?? []].flat());
    const pieces = withNames(splitAt(cell, LISTS));
    const ranges = pieces.map(rangeOf);
    const parts = asWritten(pieces.flatMap((p, i) => ranges[i]?.all ?? [p]));
    const isKnown = (part: string) => elsewhere(part) !== undefined;
    if (ranges.some((r) => r !== null)) {
      const ends = pieces.length === 1 ? ranges[0]?.ends : null;
      return parts.some(isKnown) ? ask(parts, ...(ends ? [asWritten(ends)] : [])) : { rooms: [cell], asks: null };
    }
    if (pieces.length > 1) {
      if (pieces.every(isKnown)) return { rooms: parts, asks: null };
      if (parts.some(isKnown)) return ask(parts);
      const named = within(cell);
      if (named.length > 0) return ask(parts, named);
      return cells.length + known.length > 1 && listsThings(cell, kind) ? ask(parts) : { rooms: [cell], asks: null };
    }
    const dashed = withNames(splitAt(cell, DASHES));
    const named = kind === "calendar" ? [] : within(cell);
    if (dashed.length > 1 && dashed.some(isKnown)) return ask(asWritten(dashed), named);
    // "Anna" and "Anna, private" are two calendars. Two rooms are seldom told apart like that.
    return named.length > 0 ? ask(named) : { rooms: [cell], asks: null };
  };

  // "Whole building" is every hall in it, and "All Saints, High Street" is an address. Only the owner can tell.
  const isForAll = (cell: string) => together[cell] === undefined && !names.has(sameName(cell)) && saysAll(cell);
  const single = cells.filter((cell) => !isForAll(cell)).map((cell) => [cell, read(cell)] as const);
  /** Also those that are only ever named beside another one. */
  const every = [...new Set([...rooms, ...single.flatMap(([, r]) => (r.asks ? [] : r.rooms))])].sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  const forAll = cells.filter(isForAll).map((cell) => [cell, { rooms: [cell], asks: every.length > 0 ? { cell, offers: [every] } : null }] as const);
  const readings = new Map([...single, ...forAll]);
  const first = single.flatMap(([, r]) => r.asks ?? []);
  // Which rooms there are can depend on the other answers, so "all of them" is asked after those.
  const unclear = first.length > 0 && known.length === 0 ? first : [...first, ...forAll.flatMap(([, r]) => r.asks ?? [])];
  if ([...readings].every(([cell, r]) => r.rooms.length === 1 && r.rooms[0] === cell)) return { entries, unclear };
  return {
    entries: entries.map((e) => {
      const { [kind]: labels, ...others } = e.labels;
      if (!labels) return e;
      const taken = [...new Set(labels.flatMap((cell) => readings.get(cell)?.rooms ?? [cell]))];
      return { ...e, labels: taken.length > 0 ? { ...others, [kind]: taken } : others };
    }),
    unclear,
  };
}
