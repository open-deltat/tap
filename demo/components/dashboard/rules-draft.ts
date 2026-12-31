import type { QuestionKind } from "@open-deltat/examples/lib/booking-questions";
import { DEFAULT_RULES, type BookingMode, type BookingRules } from "@open-deltat/examples/lib/booking-rules";
import type { BookableRecord } from "@open-deltat/examples/lib/public-bookables";
import { typedNumber } from "@/lib/typed-number";

// The booking rules as they stand in the owner's form: text in every field, as somebody types it. What
// is right and what is not, only the schema says (booking-rules.ts changeRules), here and on the server.

export const NOTICE_UNITS = { minutes: 1, hours: 60, days: 1_440 } as const;
export type NoticeUnit = keyof typeof NOTICE_UNITS;

export interface QuestionDraft {
  /** Tells the rows apart in the list, also before a new one has its id. */
  readonly key: string;
  readonly id: string | undefined;
  readonly kind: QuestionKind;
  readonly label: string;
  readonly required: boolean;
  readonly min: string;
  readonly max: string;
  /** One choice a line. */
  readonly options: string;
}

export interface RulesDraft {
  readonly mode: BookingMode;
  readonly askWithinHours: string;
  readonly requireLoginToBook: boolean;
  readonly aheadKind: BookingRules["ahead"]["kind"];
  readonly aheadDays: string;
  readonly aheadFrom: string;
  readonly aheadTo: string;
  readonly notice: string;
  readonly noticeUnit: NoticeUnit;
  readonly email: BookingRules["email"];
  readonly questions: readonly QuestionDraft[];
  /** The site's number, one of the owner's own (then `bookingsPerPerson`), or any number. */
  readonly perPersonKind: "usual" | "own" | "none";
  readonly bookingsPerPerson: string;
  /** Empty is no limit, here and in the two below. */
  readonly bookingsPerDay: string;
  readonly bookingsPerWeek: string;
  readonly mostTogether: string;
  readonly cancelKind: BookingRules["cancel"]["kind"];
  readonly cancelHours: string;
}

const NEW_QUESTION = { id: undefined, kind: "short_text", label: "", required: true, min: "", max: "", options: "" } as const;
export const newQuestion = (): QuestionDraft => ({ key: crypto.randomUUID(), ...NEW_QUESTION });

const textOf = (value: number | null): string => (value === null ? "" : String(value));

const questionDraft = (q: BookingRules["questions"][number]): QuestionDraft => ({
  ...NEW_QUESTION,
  key: q.id,
  id: q.id,
  kind: q.kind,
  label: q.label,
  required: q.required,
  ...(q.kind === "number" && { min: textOf(q.min), max: textOf(q.max) }),
  ...(q.kind === "choice" && { options: q.options.join("\n") }),
});

/** The largest unit in which the notice is a whole number. */
const noticeUnitOf = (minutes: number): NoticeUnit =>
  minutes > 0 && minutes % NOTICE_UNITS.days === 0 ? "days" : minutes % NOTICE_UNITS.hours === 0 ? "hours" : "minutes";

export function draftOf({ bookingMode, requireLoginToBook, rules }: Pick<BookableRecord, "bookingMode" | "requireLoginToBook" | "rules">): RulesDraft {
  const { ahead, cancel, noticeMinutes, bookingsPerPerson } = rules;
  const noticeUnit = noticeUnitOf(noticeMinutes);
  return {
    mode: bookingMode,
    askWithinHours: String(rules.askWithinHours),
    requireLoginToBook,
    aheadKind: ahead.kind,
    aheadDays: ahead.kind === "days" ? String(ahead.days) : "60",
    aheadFrom: ahead.kind === "dates" ? ahead.from : "",
    aheadTo: ahead.kind === "dates" ? ahead.to : "",
    notice: String(noticeMinutes / NOTICE_UNITS[noticeUnit]),
    noticeUnit,
    email: rules.email,
    questions: rules.questions.map(questionDraft),
    perPersonKind: bookingsPerPerson === null ? "usual" : bookingsPerPerson === "none" ? "none" : "own",
    bookingsPerPerson: typeof bookingsPerPerson === "number" ? String(bookingsPerPerson) : "",
    bookingsPerDay: textOf(rules.bookingsPerDay),
    bookingsPerWeek: textOf(rules.bookingsPerWeek),
    mostTogether: textOf(rules.mostTogether),
    cancelKind: cancel.kind,
    cancelHours: cancel.kind === "until" ? String(cancel.hours) : "24",
  };
}

const isEmpty = (text: string) => text.trim() === "";
const limitIn = (text: string): number | null => (isEmpty(text) ? null : typedNumber(text));

const questionOf = ({ id, kind, label, required, min, max, options }: QuestionDraft) => ({
  ...(id !== undefined && { id }),
  kind,
  label,
  required,
  ...(kind === "number" && { min: limitIn(min), max: limitIn(max) }),
  ...(kind === "choice" && { options: options.split("\n").filter((line) => !isEmpty(line)) }),
});

const LIMITS = ["bookingsPerDay", "bookingsPerWeek", "mostTogether"] as const;
export type Limit = (typeof LIMITS)[number];
/** What most owners never set, so it stands behind "more". */
export type MoreRule = "mode" | "requireLoginToBook" | Limit;

/** Those a calendar can have. With a plan people book its tables, and nobody approves that. */
export const moreRules = (hasPlan: boolean): readonly MoreRule[] =>
  hasPlan ? ["requireLoginToBook", ...LIMITS] : ["mode", "requireLoginToBook", ...LIMITS.filter((name) => name !== "mostTogether")];

/** Those that are not as on a new calendar. A rule that is set is never hidden, and one that could not be read has to be checked. */
export function shownFromStart(record: Pick<BookableRecord, "bookingMode" | "requireLoginToBook" | "rules" | "rulesUnread" | "floor">): readonly MoreRule[] {
  const isSet = (name: MoreRule): boolean => {
    switch (name) {
      case "mode":
        return record.bookingMode !== "instant";
      case "requireLoginToBook":
        return !record.requireLoginToBook;
      // Whether one booking can have several tables is asked of every owner with a plan.
      case "mostTogether":
        return true;
      default:
        return record.rules[name] !== DEFAULT_RULES[name];
    }
  };
  return moreRules(record.floor !== null).filter((name) => record.rulesUnread || isSet(name));
}

/**
 * What to save. A field that is not shown is left out: nothing in it can stand in the way, and a rule
 * set meanwhile, by an assistant, is not taken away unseen. A field that needs a number and has none
 * gets NaN, which the schema refuses at the field.
 */
export const changeOf = (draft: RulesDraft, shown: readonly MoreRule[]) => ({
  ...(shown.includes("mode") && { mode: draft.mode }),
  ...(shown.includes("requireLoginToBook") && { requireLoginToBook: draft.requireLoginToBook }),
  change: {
    ...(shown.includes("mode") && draft.mode === "soon" && { askWithinHours: typedNumber(draft.askWithinHours) }),
    ahead: draft.aheadKind === "days" ? { kind: "days", days: typedNumber(draft.aheadDays) } : { kind: "dates", from: draft.aheadFrom, to: draft.aheadTo },
    noticeMinutes: isEmpty(draft.notice) ? 0 : typedNumber(draft.notice) * NOTICE_UNITS[draft.noticeUnit],
    cancel: draft.cancelKind === "until" ? { kind: "until", hours: typedNumber(draft.cancelHours) } : { kind: draft.cancelKind },
    email: draft.email,
    questions: draft.questions.map(questionOf),
    bookingsPerPerson: draft.perPersonKind === "usual" ? null : draft.perPersonKind === "none" ? "none" : typedNumber(draft.bookingsPerPerson),
    ...Object.fromEntries(LIMITS.filter((name) => shown.includes(name)).map((name) => [name, limitIn(draft[name])])),
  },
});
