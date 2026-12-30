import { expect, test } from "bun:test";
import { DEFAULT_RULES, askedOf, checkFilled } from "@open-deltat/examples/lib/booking-rules";
import { filledFrom } from "./guest-form";

// From what stands in the fields to what the server gets, checked by the server's own check.

const asked = askedOf(
  {
    ...DEFAULT_RULES,
    email: "required",
    questions: [
      { id: "q_people", kind: "number", label: "How many?", required: true, min: 1, max: 8 },
      { id: "q_first", kind: "yes_no", label: "First time?", required: true },
      { id: "q_note", kind: "long_text", label: "Anything else?", required: false },
    ],
  },
  false
);
const read = (answers: Record<string, string | boolean>, email = "a@example.org") => checkFilled(asked, filledFrom(asked, { name: "Anna", email, answers }));

test("a typed number is a number, and what was left empty is not sent as an answer", () => {
  expect(read({ q_people: " 4 ", q_first: false, q_note: "  " })).toMatchObject({
    ok: true,
    value: { name: "Anna", email: "a@example.org", answers: [{ question: "How many?", answer: "4" }, { question: "First time?", answer: "No" }] },
  });
});

test("a number with a decimal comma", () => {
  expect(read({ q_people: "2,5", q_first: true })).toMatchObject({ ok: true, value: { answers: [{ answer: "2.5" }, { answer: "Yes" }] } });
});

test("each field that is missing or wrong is named, and an answer to nothing is dropped", () => {
  expect(read({ q_people: "four" }, " ")).toMatchObject({ ok: false, fields: { email: expect.any(String), q_people: "Enter a number from 1 to 8.", q_first: expect.any(String) } });
  expect(filledFrom(asked, { name: "Anna", email: "", answers: { q_old: "x" } }).answers).not.toHaveProperty("q_old");
});
