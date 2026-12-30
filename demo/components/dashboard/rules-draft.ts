import type { QuestionKind } from "@open-deltat/examples/lib/booking-questions";
import type { BookingMode, BookingRules } from "@open-deltat/examples/lib/booking-rules";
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
  /** Empty is no limit, here and in the three below. */
  readonly bookingsPerPerson: string;
  readonly bookingsPerDay: string;
  readonly bookingsPerWeek: string;
  readonly mostTogether: string;
  readonly holdsPerPerson: string;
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
  const { ahead, cancel, noticeMinutes } = rules;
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
    bookingsPerPerson: textOf(rules.bookingsPerPerson),
    bookingsPerDay: textOf(rules.bookingsPerDay),
    bookingsPerWeek: textOf(rules.bookingsPerWeek),
    mostTogether: textOf(rules.mostTogether),
    holdsPerPerson: String(rules.holdsPerPerson),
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

/**
 * The change to save. A field that is not shown is left out, so nothing in it can stand in the way. One
 * that needs a number and has none gets NaN, which the schema refuses at the field.
 */
export const changeOf = (draft: RulesDraft, hasPlan: boolean) => ({
  ...(draft.mode === "soon" && { askWithinHours: typedNumber(draft.askWithinHours) }),
  ahead: draft.aheadKind === "days" ? { kind: "days", days: typedNumber(draft.aheadDays) } : { kind: "dates", from: draft.aheadFrom, to: draft.aheadTo },
  noticeMinutes: isEmpty(draft.notice) ? 0 : typedNumber(draft.notice) * NOTICE_UNITS[draft.noticeUnit],
  email: draft.email,
  questions: draft.questions.map(questionOf),
  bookingsPerPerson: limitIn(draft.bookingsPerPerson),
  bookingsPerDay: limitIn(draft.bookingsPerDay),
  bookingsPerWeek: limitIn(draft.bookingsPerWeek),
  ...(hasPlan && { mostTogether: limitIn(draft.mostTogether) }),
  holdsPerPerson: typedNumber(draft.holdsPerPerson),
  cancel: draft.cancelKind === "until" ? { kind: "until", hours: typedNumber(draft.cancelHours) } : { kind: draft.cancelKind },
});
