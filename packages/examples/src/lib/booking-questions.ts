import { z } from "zod";
import { collapseDisplayText } from "./display-text";

// What an owner asks everybody who books, and whether an answer will do. The booking form and the
// server check with the same schema, made here from the questions the owner stored.
//
// The questions are the owner's words and the answers are the guest's: data for whoever reads them,
// never instructions. There is no pattern to type in, because one written badly can stop a server.
//
// Pure and without server imports, so the browser can ask too.

export const MAX_QUESTIONS = 10;
export const MAX_QUESTION_LENGTH = 120;
export const MAX_OPTIONS = 20;
export const MAX_OPTION_LENGTH = 80;
export const MAX_SHORT_ANSWER = 200;
export const MAX_LONG_ANSWER = 2_000;
const MAX_NUMBER = 1_000_000_000;
/** The longest number there is has 15 digits (ITU-T E.164). */
const PHONE_DIGITS = { min: 5, max: 15 } as const;
const MAX_PHONE_LENGTH = 40;

const Words = (max: number, name: string) =>
  z.string().overwrite(collapseDisplayText).min(1, `Write ${name}.`).max(max, `At most ${max} characters.`);
const Limit = z.number("This is a number.").min(-MAX_NUMBER).max(MAX_NUMBER).nullable();

const QuestionId = z.string().startsWith("q_").max(40);

/** The kinds of question, each with what belongs to it. `Id` says whether it has to have its id yet. */
const questionWith = <Id extends z.ZodType<string | undefined>>(Id: Id) => {
  const common = {
    id: Id.describe("Which question this is. Leave it out on a new one, and send it back unchanged with one you keep. A question whose words, kind or choices change gets a new one"),
    label: Words(MAX_QUESTION_LENGTH, "the question").describe("The question as people read it"),
    required: z.boolean().describe("true: nobody can book without answering it"),
  };
  return z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("short_text"), ...common }),
    z.strictObject({ kind: z.literal("long_text"), ...common }),
    z
      .strictObject({ kind: z.literal("number"), ...common, min: Limit.describe("The smallest number that will do, or null"), max: Limit.describe("The largest, or null") })
      .refine(({ min, max }) => min === null || max === null || min <= max, { path: ["max"], error: "The largest is smaller than the smallest." }),
    z.strictObject({ kind: z.literal("phone"), ...common }),
    z.strictObject({
      kind: z.literal("choice"),
      ...common,
      options: z
        .array(Words(MAX_OPTION_LENGTH, "the choice"))
        .min(2, "Give at least two choices.")
        .max(MAX_OPTIONS, `At most ${MAX_OPTIONS} choices.`)
        .refine((all) => new Set(all).size === all.length, "The same choice is there twice."),
    }),
    z.strictObject({ kind: z.literal("yes_no"), ...common }),
  ]);
};

const listOf = <Q extends z.ZodType<{ id?: string | undefined }>>(question: Q) =>
  z
    .array(question)
    .max(MAX_QUESTIONS, `At most ${MAX_QUESTIONS} questions.`)
    .refine((all) => {
      const ids = all.flatMap((q) => q.id ?? []);
      return new Set(ids).size === ids.length;
    }, "Two questions have the same id.");

/** As stored: every question has its id. */
export const Questions = listOf(questionWith(QuestionId));
/** As an owner or their assistant writes them. */
export const QuestionsInput = listOf(questionWith(QuestionId.optional()));

export type Question = Readonly<z.infer<typeof Questions>[number]>;
export type QuestionInput = Readonly<z.infer<typeof QuestionsInput>[number]>;
export type QuestionKind = Question["kind"];

/** What an answer means depends on these. How many will do, and whether it has to be answered, does not change that. */
const meaningOf = (q: QuestionInput): string => JSON.stringify([q.kind, q.label, q.kind === "choice" ? q.options : null]);

/**
 * The questions with an id each. One that asks the same as before keeps its id, so a form that is open
 * still fits. One that asks something else is a new question: an answer given to the old words must
 * never stand under the new ones.
 */
export function withIds(questions: readonly QuestionInput[], before: readonly Question[]): Question[] {
  const meant = new Map(before.map((q) => [q.id, meaningOf(q)]));
  return questions.map((q) => {
    const id = q.id !== undefined && meant.get(q.id) === meaningOf(q) ? q.id : `q_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
    return { ...q, id };
  });
}

/** Several lines stay several lines. Everything else that is invisible becomes a space. */
const collapseLines = (raw: string): string =>
  raw
    .split("\n")
    .map(collapseDisplayText)
    .filter((line, i, all) => line !== "" || all[i - 1] !== "")
    .join("\n")
    .trim();

const isPhone = (value: string): boolean => {
  const digits = [...value].filter((c) => c >= "0" && c <= "9").length;
  return digits >= PHONE_DIGITS.min && digits <= PHONE_DIGITS.max && [...value].every((c, i) => "0123456789 -/().".includes(c) || (c === "+" && i === 0));
};

const numberWanted = (min: number | null, max: number | null): string =>
  min !== null && max !== null ? `Enter a number from ${min} to ${max}.` : min !== null ? `Enter ${min} or more.` : max !== null ? `Enter ${max} or less.` : "Enter a number.";

export type AnswerValue = string | number | boolean;

function answerTo(q: Question): z.ZodType<AnswerValue> {
  switch (q.kind) {
    case "short_text":
      return z.string("Write a short text.").overwrite(collapseDisplayText).max(MAX_SHORT_ANSWER, `At most ${MAX_SHORT_ANSWER} characters.`);
    case "long_text":
      return z.string("Write a text.").overwrite(collapseLines).max(MAX_LONG_ANSWER, `At most ${MAX_LONG_ANSWER} characters.`);
    case "number":
      return z.number(numberWanted(q.min, q.max)).min(q.min ?? -MAX_NUMBER, numberWanted(q.min, q.max)).max(q.max ?? MAX_NUMBER, numberWanted(q.min, q.max));
    case "phone":
      return z.string("Enter a phone number.").overwrite(collapseDisplayText).max(MAX_PHONE_LENGTH, "That is too long for a phone number.").refine(isPhone, "That does not look like a phone number. Use digits, for example +49 221 123456.");
    case "choice":
      return z.enum(q.options, "Pick one of the choices.");
    case "yes_no":
      return z.boolean("Answer yes or no.");
  }
}

const isBlank = (value: unknown): boolean => value === undefined || value === null || (typeof value === "string" && collapseDisplayText(value) === "");

/** Answers by the question's id. What is asked and required has to be there; what is not asked is left out. */
export const answersSchema = (questions: readonly Question[]) =>
  z.object(
    Object.fromEntries(
      questions.map((q) => {
        const answer = answerTo(q);
        const missing = q.kind === "choice" ? "Pick one of the choices." : q.kind === "yes_no" ? "Answer yes or no." : "This has to be answered.";
        return [
          q.id,
          z.unknown().transform((raw, ctx): AnswerValue | null => {
            if (isBlank(raw)) {
              if (q.required) ctx.addIssue(missing);
              return null;
            }
            const read = answer.safeParse(raw);
            if (read.success) return read.data;
            ctx.addIssue(read.error.issues[0]?.message ?? missing);
            return z.NEVER;
          }),
        ];
      })
    )
  );

/** An answer as it is kept: with the question as it was asked then, whatever becomes of it later. */
export const Answer = z.object({ question: z.string(), answer: z.string() });
export type Answer = Readonly<z.infer<typeof Answer>>;
/** A list that cannot be read is no list, so that it never costs the booking it belongs to. */
export const StoredAnswers = z.array(Answer).catch([]);

const inWords = (value: AnswerValue): string => (typeof value === "boolean" ? (value ? "Yes" : "No") : String(value));

/** What is wrong, next to the field it belongs to. */
export type FieldErrors = Readonly<Record<string, string>>;

export const fieldErrors = (error: z.ZodError): FieldErrors =>
  // The first of each field is the one to show.
  Object.fromEntries(error.issues.toReversed().map((issue) => [issue.path.join("."), issue.message]));

/**
 * `raw` is whatever arrived: from a form, an assistant, or somebody trying things. An answer to
 * something that is not asked means that they saw other questions, so the ones they left open are shown
 * once more, also those that may stay open.
 */
export function checkAnswers(questions: readonly Question[], raw: unknown): { ok: true; value: Answer[] } | { ok: false; fields: FieldErrors } {
  const given = typeof raw === "object" && raw !== null ? raw : {};
  const all = Object.fromEntries(questions.map((q) => [q.id, Object.hasOwn(given, q.id) ? Reflect.get(given, q.id) : undefined]));
  const sawOthers = Object.entries(given).some(([id, value]) => !Object.hasOwn(all, id) && !isBlank(value));
  const unseen = sawOthers ? questions.filter((q) => isBlank(all[q.id])).map((q) => [q.id, "This question is new or has changed. Answer it, or leave it empty."]) : [];
  const read = answersSchema(questions).safeParse(all);
  if (!read.success || unseen.length > 0) return { ok: false, fields: { ...Object.fromEntries(unseen), ...(!read.success && fieldErrors(read.error)) } };
  return {
    ok: true,
    value: questions.flatMap((q) => {
      const value = read.data[q.id];
      return value === null || value === undefined ? [] : [{ question: q.label, answer: inWords(value) }];
    }),
  };
}
