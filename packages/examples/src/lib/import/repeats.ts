// How often a row of a table happens, as people write it: "Weekly until 30 March", "jeden Montag",
// "14-tägig". What a text seems to mean is only ever offered to the owner, because the rest of it can
// change everything: "weekly, but not in the holidays".

export const PATTERNS = ["daily", "weekly", "every two weeks", "monthly on that date", "monthly on that weekday"] as const;
export type Pattern = (typeof PATTERNS)[number];

const ONCE = ["", "-", "0", "1", "no", "n", "none", "never", "once", "one-off", "one off", "single", "false", "does not repeat", "not recurring", "nein", "nie", "keine", "einmalig", "einzeltermin", "non", "jamais", "una vez", "nooit"];
/** Two weeks before one: "every 2 weeks" has a week in it too. */
const SOUNDS: readonly (readonly [Pattern, readonly string[]])[] = [
  ["every two weeks", ["every two weeks", "every 2 weeks", "every other week", "every second week", "biweekly", "bi-weekly", "fortnight", "14-tägig", "14 tägig", "14-tägl", "14 tage", "zweiwöch", "2-wöch", "2 wöch", "alle zwei wochen", "alle 2 wochen", "toutes les deux semaines", "toutes les 2 semaines", "cada dos semanas", "ogni due settimane", "tweewekelijks", "om de week"]],
  ["weekly", ["weekly", "every week", "each week", "wöchentlich", "wöchentl", "jede woche", "hebdomadaire", "chaque semaine", "toutes les semaines", "semanal", "cada semana", "settimanale", "ogni settimana", "wekelijks", "elke week", "weekdays", "werktäglich", "werktags", "every mon", "every tue", "every wed", "every thu", "every fri", "every sat", "every sun", "jeden mo", "jeden di", "jeden mi", "jeden do", "jeden fr", "jeden sa", "jeden so"]],
  ["daily", ["daily", "every day", "each day", "täglich", "jeden tag", "quotidien", "tous les jours", "diario", "cada día", "giornaliero", "ogni giorno", "dagelijks", "elke dag"]],
  ["monthly on that date", ["monthly", "every month", "each month", "monatlich", "jeden monat", "mensuel", "mensual", "cada mes", "mensile", "ogni mese", "maandelijks", "elke maand"]],
];
/** Says that it repeats, and not in a way that is one of the patterns. */
const ALSO_REPEATS = ["repeat", "recurring", "yearly", "annually", "every", "serientermin", "terminserie", "wiederhol", "jährlich", "jeden", "jede ", "alle zwei", "chaque", "récurrent", "ogni", "cada", "elke"];

export const isOnce = (text: string): boolean => ONCE.includes(text.toLowerCase());
export const guessPattern = (text: string): Pattern | null => SOUNDS.find(([, sounds]) => sounds.some((s) => text.toLowerCase().includes(s)))?.[0] ?? null;
export const soundsRepeating = (text: string): boolean => guessPattern(text) !== null || ALSO_REPEATS.some((s) => text.toLowerCase().includes(s));

const TIMES = ["x", "times", "sessions", "lessons", "classes", "weeks", "mal", "termine", "stunden", "wochen", "fois", "séances", "semaines", "veces", "clases", "semanas", "volte", "lezioni", "settimane", "keer", "weken"];
const EACH = ["every", "alle", "toutes", "les", "cada", "ogni", "elke", "om", "de"];
/** "Weekly, 10 times" and "10x wöchentlich", but not the 2 of "every 2 weeks". */
export function timesIn(text: string): number | null {
  const words = text.toLowerCase().split(" ").filter(Boolean).map((w) => (w.endsWith(",") || w.endsWith(".") ? w.slice(0, -1) : w));
  for (const [i, word] of words.entries()) {
    const joined = word.endsWith("x") ? word.slice(0, -1) : word.startsWith("x") ? word.slice(1) : null;
    const isCounted = joined !== null || (TIMES.includes(words[i + 1] ?? "") && !EACH.includes(words[i - 1] ?? ""));
    const count = Number(joined ?? word);
    if (isCounted && word !== "x" && Number.isInteger(count) && count > 0) return count;
  }
  return null;
}

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;

/**
 * The days a row happens on, from its first to its last, but none before `from`. Days are midnights as
 * if the clock were UTC. Where the row names weekdays (0 = Sunday), its first day may be another one:
 * a term starts on a Monday, and the lesson is on Tuesdays.
 */
export function daysOf(pattern: Pattern, first: number, last: number, from: number, weekdays: readonly number[] | null): number[] {
  const begins = new Date(first);
  const sundayBefore = first - begins.getUTCDay() * DAY_MS;
  const onDays = weekdays ?? [begins.getUTCDay()];
  const nth = (day: Date) => Math.ceil(day.getUTCDate() / 7);
  const happens = (at: number): boolean => {
    const day = new Date(at);
    switch (pattern) {
      case "daily":
        return weekdays === null || weekdays.includes(day.getUTCDay());
      case "weekly":
        return onDays.includes(day.getUTCDay());
      case "every two weeks":
        return onDays.includes(day.getUTCDay()) && Math.floor((at - sundayBefore) / WEEK_MS) % 2 === 0;
      case "monthly on that date":
        return day.getUTCDate() === begins.getUTCDate();
      case "monthly on that weekday":
        return day.getUTCDay() === begins.getUTCDay() && nth(day) === nth(begins);
    }
  };
  const start = Math.max(first, from - (from % DAY_MS));
  return Array.from({ length: Math.max(0, Math.floor((last - start) / DAY_MS) + 1) }, (_, i) => start + i * DAY_MS).filter(happens);
}
