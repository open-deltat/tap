import { UTCDate, utc } from "@date-fns/utc";
import { isValid, parse as parseDate } from "date-fns";
import { enUS } from "date-fns/locale";
import { Temporal } from "./source";

// The ways people and systems write a day and a time in a table: "Di., 05.01.2027", "5. Januar 2027",
// "Mon, Jan 11, 2027", "14 Uhr", "9am". The names of months and weekdays come from the runtime's own
// tables, one language at a time. A text with any other word in it is not read, so it gets asked about
// or listed. A weekday has to fit its date.

const LANGUAGES = ["en", "de", "fr", "es", "it", "nl"] as const;
type Language = (typeof LANGUAGES)[number];

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
/** In use, and not in the runtime's tables. */
const ALSO: Readonly<Record<Language, { readonly months: Readonly<Record<string, number>>; readonly weekdays: Readonly<Record<string, number>> }>> = {
  en: { months: { sept: 8 }, weekdays: { tues: 2, wednes: 3, thur: 4, thurs: 4 } },
  de: { months: { jän: 0, jänner: 0, mär: 2, mrz: 2, jun: 5, jul: 6, sep: 8 }, weekdays: { sonnabend: 6 } },
  fr: { months: {}, weekdays: {} },
  es: { months: { sep: 8, set: 8 }, weekdays: {} },
  it: { months: {}, weekdays: {} },
  nl: { months: {}, weekdays: {} },
};

interface Names {
  readonly months: ReadonlyMap<string, number>;
  /** 0 = Sunday. */
  readonly weekdays: ReadonlyMap<string, number>;
}
const namesIn = (language: Language): Names => {
  const named = (count: number, day: (i: number) => number, part: "month" | "weekday"): [string, number][] =>
    (["long", "short"] as const).flatMap((style) => {
      const format = new Intl.DateTimeFormat(language, { [part]: style, timeZone: "UTC" });
      return Array.from({ length: count }, (_, i): [string, number] => [format.format(day(i)).toLowerCase().replaceAll(".", ""), i]);
    });
  const months = new Map([...named(12, (i) => Date.UTC(2027, i, 1), "month"), ...Object.entries(ALSO[language].months)]);
  // 3 January 2027 is a Sunday. Spanish "mar" is Tuesday and March, and only the month is kept.
  const weekdays = new Map([...named(7, (i) => Date.UTC(2027, 0, 3 + i), "weekday"), ...Object.entries(ALSO[language].weekdays)].filter(([name]) => !months.has(name)));
  return { months, weekdays };
};
const NAMES = new Map(LANGUAGES.map((l) => [l, namesIn(l)]));

/** Words around a date that say nothing about it. */
const FILLERS = ["um", "at", "on", "the", "of", "den", "der", "am", "le", "à", "de", "del", "el", "a", "las", "alle", "ore", "il", "om", "op"];
const ORDINALS = ["st", "nd", "rd", "th", "er"];
const CLOCK = ["uhr", "h", "uur"];

const isDigit = (c: string | undefined): boolean => c !== undefined && c >= "0" && c <= "9";
const isLetter = (c: string): boolean => c.toLowerCase() !== c.toUpperCase();
const kindOf = (c: string): string => (isDigit(c) ? "digit" : isLetter(c) ? "letter" : c);

/** The runs of digits and of letters, and every other sign alone. */
const runsIn = (text: string): string[] =>
  [...text].reduce<string[]>((runs, c) => {
    const last = runs.at(-1);
    return last !== undefined && kindOf(last.charAt(0)) === kindOf(c) && (isDigit(c) || isLetter(c)) ? [...runs.slice(0, -1), last + c] : [...runs, c];
  }, []);

interface Plain {
  /** With English months between spaces, AM and PM, and nothing else in letters but T and Uhr. */
  readonly text: string;
  readonly weekday: number | null;
}

function plainOf(written: string, { months, weekdays }: Names): Plain | null {
  const lower = written.toLowerCase().replaceAll("a.m.", "am").replaceAll("p.m.", "pm").replaceAll("\u00a0", " ").replaceAll("\u202f", " ");
  const runs = runsIn(lower);
  const out: string[] = [];
  let weekday: number | null = null;
  for (const [i, run] of runs.entries()) {
    const [before, after] = [runs[i - 1] ?? "", runs[i + 1] ?? ""];
    const beforeWord = before === " " ? (runs[i - 2] ?? "") : before;
    const afterWord = after === " " ? (runs[i + 2] ?? "") : after;
    const month = months.get(run);
    if (isDigit(run.charAt(0)) || run === ":" || run === " " || run === "+") out.push(run);
    else if (run === ",") out.push(" ");
    else if (run === ".") out.push(isDigit(beforeWord.charAt(0)) && isDigit(afterWord.charAt(0)) ? "." : " ");
    // Beside a month in letters, the sign only joins: 12-Jan-2027.
    else if (run === "-" || run === "/") out.push(isLetter(before.charAt(0)) || isLetter(after.charAt(0)) ? " " : run);
    else if (month !== undefined) out.push(` ${MONTHS[month]} `);
    else if (weekdays.has(run)) {
      if (weekday !== null) return null;
      weekday = weekdays.get(run) ?? null;
    } else if ((run === "am" || run === "pm") && isDigit(beforeWord.charAt(0))) out.push(` ${run.toUpperCase()}`);
    else if (run === "t" && isDigit(before.charAt(0)) && isDigit(after.charAt(0))) out.push("T");
    else if (CLOCK.includes(run) && isDigit(beforeWord.charAt(0))) out.push(isDigit(afterWord.charAt(0)) ? ":" : " Uhr");
    else if (!(ORDINALS.includes(run) && isDigit(before.charAt(0))) && !FILLERS.includes(run)) return null;
  }
  // "5. 1. 2027" and "9 Uhr 30" lose the spaces around their signs, and nothing else does.
  const text = out.join("").split(" ").filter(Boolean).join(" ").replaceAll(". ", ".").replaceAll(" .", ".").replaceAll(": ", ":").replaceAll(" :", ":");
  return { text, weekday };
}

const cache = new Map<string, Plain | null>();
function plainIn(language: Language, written: string): Plain | null {
  const key = `${language} ${written}`;
  const known = cache.get(key);
  if (known !== undefined) return known;
  const names = NAMES.get(language);
  const plain = names ? plainOf(written, names) : null;
  // A table repeats its days. More than that is not worth keeping.
  if (cache.size > 20_000) cache.clear();
  cache.set(key, plain);
  return plain;
}

const DATES = ["yyyy-MM-dd", "yyyy/MM/dd", "yyyy.MM.dd", "yyyyMMdd", "d.M.yyyy", "d.M.yy", "d/M/yyyy", "M/d/yyyy", "d/M/yy", "M/d/yy", "d-M-yyyy", "M-d-yyyy", "d MMM yyyy", "MMM d yyyy", "yyyy MMM d", "d MMM yy"];
export const DAYS: readonly string[] = DATES;
export const TIMES: readonly string[] = ["HH:mm", "HH:mm:ss", "h:mm a", "h:mm:ss a", "h.mm a", "h a", "HH.mm", "HH:mm 'Uhr'", "HH.mm 'Uhr'", "H 'Uhr'"];
export const MOMENTS: readonly string[] = DATES.flatMap((d) => [" ", "'T'", " - "].flatMap((j) => TIMES.map((t) => d + j + t)));

/** A way to write it that cannot be taken for another. With a slash or a dash, day and month can be. */
const isClear = (format: string): boolean => !["d/", "M/", "d-", "M-"].some((start) => format.startsWith(start));

export interface Format {
  readonly kind: "format";
  readonly format: string;
  readonly language: Language;
}
export type Written = { readonly kind: "instants" } | Format;

/** The written time as if the clock were UTC, or null. Read in UTC so that the server's own clock changes shift nothing. */
export function readAs({ format, language }: Pick<Format, "format" | "language">, written: string): number | null {
  const plain = plainIn(language, written);
  if (plain === null) return null;
  const date = parseDate(plain.text, format, new UTCDate(2000, 0, 1), { in: utc, locale: enUS });
  const hasDay = format.includes("yy");
  if (!isValid(date) || date.getUTCFullYear() < (hasDay ? 1990 : 0) || date.getUTCFullYear() >= 2100) return null;
  return plain.weekday === null || (hasDay && date.getUTCDay() === plain.weekday) ? date.getTime() : null;
}

/** A time that says its own offset, such as 2027-01-05T09:00:00Z. */
export function instantOf(text: string): number | null {
  try {
    return Temporal.Instant.from(text.replace(" UTC", "Z").replace(" +", "+")).epochMilliseconds;
  } catch {
    return null;
  }
}

/** Read without the rest of its column, which only works for what has one meaning: "2pm", "5. Januar 2027". */
export function readClear(formats: readonly string[], written: string): number | null {
  for (const language of LANGUAGES) {
    for (const format of formats) {
      const read = isClear(format) ? readAs({ format, language }, written) : null;
      if (read !== null) return read;
    }
  }
  return null;
}

/** By the column's own way, or else on its own. */
export const readBy = (way: Written | undefined, formats: readonly string[], written: string): number | null => {
  if (written === "") return null;
  if (way?.kind === "instants") return instantOf(written);
  return (way ? readAs(way, written) : null) ?? readClear(formats, written);
};

/**
 * How a column writes its dates or times: the ways that read every value, or else the most, which
 * has to be half of them. Two ways are returned when they disagree, as 03/04 does between countries.
 */
export async function waysToRead(values: readonly string[], formats: readonly string[], turn: () => Promise<void>): Promise<Written[]> {
  await turn();
  const filled = [...new Set(values)].filter((v) => v !== "");
  if (filled.length === 0) return [];
  const sample = filled.slice(0, 40);
  const mostOf = (read: (value: string) => boolean) => sample.filter(read).length >= sample.length / 2;
  if (mostOf((v) => instantOf(v) !== null)) return [{ kind: "instants" }];
  // Most tables have no words in their dates, and then every language reads them alike.
  const languages = new Map(LANGUAGES.filter((l) => mostOf((v) => plainIn(l, v) !== null)).map((l): [string, Language] => [JSON.stringify(sample.map((v) => plainIn(l, v))), l]).reverse());
  const all = [...languages.values()].flatMap((language) => formats.map((format): Format => ({ kind: "format", format, language })));
  // Hundreds of ways to write a moment are tried, so most have to fail on the first few values.
  const possible = all.filter((way) => sample.slice(0, 5).some((v) => readAs(way, v) !== null));
  const likely = possible.filter((way) => mostOf((v) => readAs(way, v) !== null));
  const scored: { way: Format; n: number; read: string }[] = [];
  for (const way of likely) {
    const read: (number | null)[] = [];
    for (const value of filled) {
      await turn();
      read.push(readAs(way, value));
    }
    scored.push({ way, n: read.filter((r) => r !== null).length, read: read.join() });
  }
  const best = Math.max(0, ...scored.map((s) => s.n));
  // Ways that read every value alike are one.
  return best === 0 ? [] : [...new Map(scored.filter((s) => s.n === best).map(({ way, read }) => [read, way])).values()];
}

const RANGE_JOINTS = [" - ", "-", " – ", "–", "—", " to ", " bis ", " à ", " a ", " tot "];
/** "09:00-10:00" as its two times. */
export function rangeIn(text: string): [string, string] | null {
  const isTime = (part: string) => TIMES.some((format) => LANGUAGES.some((language) => readAs({ format, language }, part) !== null));
  const parts = RANGE_JOINTS.map((joint) => text.split(joint).map((p) => p.trim())).find((p) => p.length === 2 && p.every(isTime));
  const [from, to] = parts ?? [];
  return from !== undefined && to !== undefined ? [from, to] : null;
}

/** The weekdays a cell names and nothing else: "Mon", "Mo + Mi", "Dienstags", "Mon-Fri". */
export function weekdaysIn(text: string): number[] | null {
  const runs = runsIn(text.toLowerCase()).filter((run) => run !== " " && run !== ".");
  const isRange = runs.length === 3 && ["-", "–", "to", "bis"].includes(runs[1] ?? "");
  const words = runs.filter((w, i) => !(isRange && i === 1) && ![",", ";", "+", "&", "/", "and", "und", "et", "y", "e", "en"].includes(w));
  for (const { weekdays } of NAMES.values()) {
    const days = words.flatMap((w) => weekdays.get(w) ?? weekdays.get(w.endsWith("s") ? w.slice(0, -1) : w) ?? []);
    const [first, last] = days;
    if (first === undefined || last === undefined || days.length < words.length) {
      if (first !== undefined && words.length === 1) return days;
      continue;
    }
    return isRange ? Array.from({ length: ((last - first + 7) % 7) + 1 }, (_, i) => (first + i) % 7) : days;
  }
  return null;
}

const WORKING_DAYS = ["weekday", "weekdays", "werktags", "werktäglich", "wochentags"];
/** The weekdays a longer text names: "every Monday and Thursday", "jeden Mo + Do". Two letters are one only with a capital. */
export function weekdaysWithin(text: string): number[] | null {
  const words = runsIn(text).filter((run) => isLetter(run.charAt(0)));
  if (words.some((w) => WORKING_DAYS.includes(w.toLowerCase()))) return [1, 2, 3, 4, 5];
  const dayOf = (word: string): number | undefined => {
    const small = word.toLowerCase();
    if (word.length === 2 && word.charAt(0) === small.charAt(0)) return undefined;
    const singular = small.length > 4 && small.endsWith("s") ? small.slice(0, -1) : small;
    return [...NAMES.values()].map(({ weekdays }) => weekdays.get(small) ?? weekdays.get(singular)).find((d) => d !== undefined);
  };
  const days = [...new Set(words.flatMap((w) => dayOf(w) ?? []))];
  return days.length > 0 ? days : null;
}

/**
 * The day a text names, and the text without it: "Weekly until 30 March 2027". Numbers that can be
 * taken two ways are read as `way` has them, and the day is null where that doesn't settle it.
 */
export function dayWithin(text: string, way: Written | undefined): { readonly day: number | null; readonly rest: string } | null {
  const words = text.split(" ").filter(Boolean);
  const own = way?.kind === "format" ? DATES.find((d) => way.format.startsWith(d)) : undefined;
  for (const length of [3, 2, 1]) {
    for (let from = 0; from + length <= words.length; from += 1) {
      const part = words.slice(from, from + length).join(" ");
      if (![...part].some(isDigit)) continue;
      const sure = (way?.kind === "format" && own !== undefined ? readAs({ language: way.language, format: own }, part) : null) ?? readClear(DATES, part);
      const [day, other] = sure === null ? new Set(DATES.flatMap((format) => readAs({ language: "en", format }, part) ?? [])) : [sure];
      if (day !== undefined) return { day: other === undefined ? day : null, rest: [...words.slice(0, from), "…", ...words.slice(from + length)].join(" ") };
    }
  }
  return null;
}

/** Without HH.mm, which is how prices are written too. */
const SURE_TIMES = TIMES.filter((format) => format !== "HH.mm");
/** A day without its year: "14/01", "15 March", "March 15". */
const SHORT_DAYS = ["d/M", "d MMM", "MMM d"];
const isShortDay = (text: string): boolean =>
  // 15.02 is a price as well. With a dot at its end it is a day.
  [...SHORT_DAYS, ...(text.endsWith(".") ? ["d.M"] : [])].some((format) => LANGUAGES.some((language) => readAs({ format, language }, text) !== null));
/** Whether a text says a time or a date somewhere: "arrives at 17:30", "ab 9 Uhr", "from 5/3/2027", "not on 15.02.". */
export const mentionsTime = (text: string): boolean => {
  const words = text.replaceAll("(", " ").replaceAll(")", " ").split(" ").filter(Boolean);
  const pieces = words.flatMap((word, i) => [word, ...(words[i + 1] === undefined ? [] : [`${word} ${words[i + 1]}`])]);
  return pieces.some((p) => [...p].some(isDigit) && (readClear(SURE_TIMES, p) !== null || isShortDay(p))) || dayWithin(text, undefined) !== null;
};

export const isDayFirst = ({ format }: Format): boolean => format.indexOf("d") < format.indexOf("M") || format.indexOf("y") < format.indexOf("d");
/** 03/04/2027, where day and month can be taken for each other. */
export const isNumbered = ({ format }: Format): boolean => !format.includes("MMM") && format.indexOf("y") > format.indexOf("M");
