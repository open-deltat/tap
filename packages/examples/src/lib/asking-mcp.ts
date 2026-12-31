import { z } from "zod";
import type { Answer, Question } from "./booking-questions";
import { cancelInWords, rulesInWords, type Asked, type BookingRules, type Refusal } from "./booking-rules";
import { isList, type Plan } from "./people-list";
import type { RequestContact } from "./meeting-requests";

// How an assistant learns what a calendar asks for, hands over the answers, and hears what is missing.
// A question is its owner's words and an answer the guest's, so both are always under a key that says
// whose they are.

export const AnswersInput = z
  .record(z.string().max(40), z.union([z.string(), z.number(), z.boolean()]))
  .describe(
    "What the person answered to the calendar's own questions, by question id: text for short_text, long_text and phone, a number for number, one of the choices word for word for choice, true or false for yes_no. Ask the person. Never answer for them or make one up"
  );

export const YourEmail = z
  .string()
  .max(400)
  .optional()
  .describe("The person's email address, only when their sign-in shares none and the calendar asks for one. Ask the person. The address of their sign-in always comes first");

/** The address to book with. A typed one never replaces the one the sign-in vouches for. */
export const emailOf = (contact: RequestContact | null, typed: string | undefined): string | null => contact?.email ?? (typed?.trim() || null);

const questionView = (q: Question) => ({
  id: q.id,
  written_by_owner: q.label,
  type: q.kind,
  required: q.required,
  ...(q.kind === "number" && { min: q.min, max: q.max }),
  ...(q.kind === "choice" && { choices: q.options }),
});

const EMAIL_ASKED = { none: "not asked for", optional: "optional", required: "required" } as const;

/** What has to be filled in to book, or to ask for a meeting. `asked` is askedOf (booking-rules.ts). */
export const askedView = (asked: Asked) => ({
  email: EMAIL_ASKED[asked.email],
  ...(asked.questions.length > 0 && { questions: asked.questions.map(questionView) }),
});

export const rulesView = (rules: BookingRules, floor: Plan | null): string => rulesInWords({ rules, hasPlan: floor !== null, isList: isList(floor) }).join(" ");

export const cancelView = cancelInWords;

/** Answers as somebody who may see them reads them. */
export const answersView = (answers: readonly Answer[] | undefined) => (answers && answers.length > 0 ? { answers: answers.map((a) => ({ question: a.question, answer: a.answer })) } : {});

/** A refusal with what is missing, each with the question it belongs to, so that an assistant can ask the person. */
export function refusalView({ error, fields, asked }: Refusal) {
  const questions = new Map((asked?.questions ?? []).map((q) => [q.id, q]));
  const missing = Object.entries(fields ?? {}).map(([field, problem]) => {
    const question = questions.get(field);
    return { field, problem, ...(question && { question: questionView(question) }) };
  });
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify({
          error: "REFUSED",
          message: error,
          ...(missing.length > 0 && { missing, next: "Ask the person for these, then try again. Pass an email address as your_email, the rest as answers." }),
        }),
      },
    ],
    isError: true,
  };
}
