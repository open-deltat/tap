import { Temporal } from "./source";

// How long a booking is, as people and systems write it in a table: "90", "1:30", "1h 30m", "2 Std.".
// A number alone is only understood with a unit from somewhere else: 1.5 is hours in one export and
// a number of something else in the next.

const MINUTE = ["m", "min", "mins", "minute", "minutes", "minuten", "minuto", "minutos", "minuti", "minuut"];
const HOUR = ["h", "hr", "hrs", "hour", "hours", "std", "stunde", "stunden", "heure", "heures", "hora", "horas", "ora", "ore", "uur"];
const DAY = ["d", "day", "days", "tag", "tage", "jour", "jours", "dia", "dias", "día", "días", "giorno", "giorni", "dag", "dagen"];
const UNITS = new Map([...MINUTE.map((u) => [u, 1] as const), ...HOUR.map((u) => [u, 60] as const), ...DAY.map((u) => [u, 1_440] as const)]);

export type Unit = "minutes" | "hours";
export type Duration = { readonly minutes: number } | { readonly bare: number };

const isDigit = (c: string): boolean => c >= "0" && c <= "9";
const numberOf = (text: string): number | null => {
  const value = Number(text.replace(",", "."));
  return text !== "" && Number.isFinite(value) ? value : null;
};

/** Numbers and words in turn: "1h 30 min." is 1, h, 30, min. */
function tokensOf(text: string): string[] {
  return [...text.toLowerCase()].reduce<{ tokens: string[]; kind: "number" | "word" | null }>(
    ({ tokens, kind }, c, i, all) => {
      const next = all[i + 1] ?? "";
      const inNumber = isDigit(c) || ((c === "." || c === ",") && kind === "number" && isDigit(next));
      const now = inNumber ? "number" : c === " " || c === "." ? null : "word";
      if (now === null) return { tokens, kind: null };
      return now === kind ? { tokens: [...tokens.slice(0, -1), `${tokens.at(-1) ?? ""}${c}`], kind } : { tokens: [...tokens, c], kind: now };
    },
    { tokens: [], kind: null }
  ).tokens;
}

/** Null where it cannot be told. */
export function durationOf(text: string): Duration | null {
  const trimmed = text.trim();
  const whole = (minutes: number): Duration | null => (minutes > 0 ? { minutes } : null);
  if (trimmed.toUpperCase().startsWith("P")) {
    try {
      return whole(Temporal.Duration.from(trimmed.toUpperCase()).total({ unit: "minutes", relativeTo: "2027-01-01" }));
    } catch {
      return null;
    }
  }
  const clock = trimmed.split(":");
  if (clock.length === 2 || clock.length === 3) {
    const [hours, minutes, seconds = 0] = clock.map((part) => (part !== "" && [...part].every(isDigit) ? Number(part) : null));
    // 30:00 is half an hour in one table and more than a day in the next.
    if (hours === undefined || hours === null || minutes === undefined || minutes === null || seconds === null || hours > 12 || minutes > 59) return null;
    return whole(hours * 60 + minutes + seconds / 60);
  }
  const tokens = tokensOf(trimmed);
  const [only] = tokens;
  if (tokens.length === 1 && only !== undefined) {
    const bare = numberOf(only);
    return bare !== null && bare > 0 ? { bare } : null;
  }
  const parts = Array.from({ length: Math.ceil(tokens.length / 2) }, (_, i) => ({ value: numberOf(tokens[i * 2] ?? ""), unit: tokens[i * 2 + 1] }));
  const minutes = parts.map(({ value, unit }, i) => {
    // "1h30": a last number without a unit counts minutes after hours.
    const factor = unit === undefined ? (i > 0 && UNITS.get(parts[i - 1]?.unit ?? "") === 60 ? 1 : undefined) : UNITS.get(unit);
    return value === null || factor === undefined ? null : value * factor;
  });
  return minutes.every((m) => m !== null) ? whole(minutes.reduce((a, b) => a + b, 0)) : null;
}

/** Whether a text says a length somewhere: "30 min before", "plus 2 Std. Aufbau". Not "5 m", which can be metres. */
export function mentionsLength(text: string): boolean {
  const tokens = tokensOf(text);
  return tokens.some((token, i) => numberOf(token) !== null && (tokens[i + 1] ?? "").length > 1 && UNITS.has(tokens[i + 1] ?? ""));
}

/** What the numbers alone in a column count, or null where neither its heading nor the numbers settle it. */
export function unitOf(heading: string, values: readonly number[]): Unit | null {
  const words = tokensOf(heading.replaceAll("_", " ").replaceAll("(", " ").replaceAll(")", " "));
  // Also run together, as in DurationMinutes.
  const means = (units: readonly string[]) => words.some((word) => units.some((u) => word === u || (u.length >= 3 && word.endsWith(u))));
  const [minutes, hours] = [means(MINUTE), means(HOUR)];
  if (minutes !== hours) return minutes ? "minutes" : "hours";
  // Nobody writes 45 hours, 50 hours and 90 hours in one column of appointments.
  return values.length > 0 && values.every((v) => v >= 15 && v % 5 === 0) ? "minutes" : null;
}
