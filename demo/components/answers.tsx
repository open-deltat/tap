import type { Answer } from "@open-deltat/examples/lib/booking-questions";

/** What a guest answered to the owner's questions, for the two of them. */
export function Answers({ answers }: { answers: readonly Answer[] }) {
  if (answers.length === 0) return null;
  return (
    <dl className="mt-1 flex flex-col gap-1 text-sm [overflow-wrap:anywhere]">
      {answers.map(({ question, answer }, i) => (
        <div key={i}>
          <dt className="text-dt-ink-3">{question}</dt>
          <dd className="whitespace-pre-line text-dt-ink">{answer}</dd>
        </div>
      ))}
    </dl>
  );
}
