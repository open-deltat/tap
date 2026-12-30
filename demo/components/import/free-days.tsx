import type { Choices } from "@open-deltat/examples/lib/import/understand";
import type { FreeLine } from "@open-deltat/examples/lib/import/unsure";
import { AnswerEach } from "./answer-each";

type Answers = NonNullable<Choices["freeDays"]>;

const WAYS = [
  { choice: "close", one: "Keep closed", all: "Keep all closed" },
  { choice: "open", one: "Leave open", all: "Leave all open" },
] as const;

/** Whole days marked as free in the old calendar. A holiday and a birthday look the same there, so nothing is picked before the owner does. */
export const FreeDays = ({ days, answers, onAnswer }: { days: readonly FreeLine[]; answers: Answers; onAnswer: (answers: Answers) => void }) => (
  <AnswerEach name="free" lines={days} ways={WAYS} answerOf={(d) => answers[d.id]} onAnswer={(more) => onAnswer({ ...answers, ...more })} />
);
