/** How long one import may think in all. A real calendar of thousands of entries needs a fraction of a second. */
const BUDGET_MS = 5_000;
/** How long it may think before others get their turn: the same process serves every booking page. */
const TURN_MS = 25;

export class TooMuchWork extends Error {}

/** Call it inside a long loop. It lets other requests run now and then, and stops a file made to keep the server busy. */
export function takeTurns(): () => Promise<void> {
  const work = { spent: 0, since: performance.now() };
  return async () => {
    const turn = performance.now() - work.since;
    if (turn < TURN_MS) return;
    work.spent += turn;
    if (work.spent > BUDGET_MS) throw new TooMuchWork();
    await new Promise((resolve) => setImmediate(resolve));
    work.since = performance.now();
  };
}
