import { useCallback, useState } from "react";
import type { FieldErrors } from "@open-deltat/examples/lib/booking-questions";
import { checkFilled, type Asked, type Filled, type Refusal } from "@open-deltat/examples/lib/booking-rules";
import { typedNumber } from "@/lib/typed-number";
import type { Prefill } from "./prefill";

// What a guest fills in, checked in the browser with the same schema the server decides with
// (booking-rules.ts checkFilled). Shared by the form that books and the one that asks the owner.

type TypedAnswer = string | boolean;

/** As it stands in the fields. */
export interface Typed extends Prefill {
  /** By the question's id. */
  readonly answers: Readonly<Record<string, TypedAnswer>>;
}

const answerFrom = (kind: Asked["questions"][number]["kind"], typed: TypedAnswer | undefined): string | number | boolean | null =>
  typed === undefined || (typeof typed === "string" && typed.trim() === "") ? null : kind === "number" ? typedNumber(String(typed)) : typed;

/** What the server gets for it: a number is a number, and what was left empty is left out. */
export const filledFrom = (asked: Asked, { name, email, answers }: Typed): Filled => ({
  name,
  email: email.trim() || null,
  answers: Object.fromEntries(asked.questions.map((q) => [q.id, answerFrom(q.kind, answers[q.id])])),
});

const errorsIn = (asked: Asked, typed: Typed): FieldErrors => {
  const checked = checkFilled(asked, filledFrom(asked, typed));
  return checked.ok ? {} : checked.fields;
};

export const fieldId = (field: string) => `guest-${field}`;

const focusFirst = (asked: Asked, errors: FieldErrors) => {
  const first = ["name", "email", ...asked.questions.map((q) => q.id)].find((field) => errors[field] !== undefined);
  // After the render that may just have added the field.
  if (first) requestAnimationFrame(() => document.getElementById(fieldId(first))?.focus());
};

export type GuestForm = ReturnType<typeof useGuestForm>;

export function useGuestForm(initial: Asked, prefill: Prefill) {
  /** The owner may change what they ask while the page is open. A refusal then brings what is asked now. */
  const [asked, setAsked] = useState(initial);
  const [typed, setTyped] = useState<Typed>({ ...prefill, answers: {} });
  const [errors, setErrors] = useState<FieldErrors>({});

  const change = (field: string, next: Typed) => {
    setTyped(next);
    // Somebody who is still typing is not told off. What was wrong is checked again with every key.
    if (errors[field] === undefined) return;
    const wrong = errorsIn(asked, next)[field];
    const others = Object.fromEntries(Object.entries(errors).filter(([name]) => name !== field));
    setErrors(wrong === undefined ? others : { ...others, [field]: wrong });
  };

  /** What to send, or null when something is missing, which each field then says. */
  const check = (): Filled | null => {
    const wrong = errorsIn(asked, typed);
    setErrors(wrong);
    if (Object.keys(wrong).length === 0) return filledFrom(asked, typed);
    focusFirst(asked, wrong);
    return null;
  };

  /** Show the server's refusal at the fields it is about. Everything typed stays. */
  const refused = ({ fields, asked: now }: Refusal) => {
    if (now) setAsked(now);
    if (!fields) return;
    setErrors(fields);
    focusFirst(now ?? asked, fields);
  };

  const reset = useCallback(() => {
    setTyped({ name: prefill.name, email: prefill.email, answers: {} });
    setErrors({});
  }, [prefill.name, prefill.email]);

  return {
    asked,
    typed,
    errors,
    setName: (name: string) => change("name", { ...typed, name }),
    setEmail: (email: string) => change("email", { ...typed, email }),
    setAnswer: (id: string, answer: TypedAnswer) => change(id, { ...typed, answers: { ...typed.answers, [id]: answer } }),
    check,
    refused,
    reset,
  };
}
