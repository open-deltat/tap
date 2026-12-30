/** A key is remembered this long: past any double press, reload or retry of the same form. */
const KEPT_MS = 3_600_000;

/**
 * The same thing asked for twice under one key is made once, and both askers get it: a double press,
 * or a page that asks again after signing in. A refusal is not kept, so it can be tried again.
 */
export function createOnce<T extends { ok: boolean }>(now: () => number = Date.now) {
  const asked = new Map<string, { at: number; answer: Promise<T> }>();
  return (key: string, make: () => Promise<T>): Promise<T> => {
    for (const [old, { at }] of asked) if (now() - at >= KEPT_MS) asked.delete(old);
    const before = asked.get(key);
    if (before) return before.answer;
    const answer = make().then(
      (made) => {
        if (!made.ok) asked.delete(key);
        return made;
      },
      (err: unknown) => {
        asked.delete(key);
        throw err;
      }
    );
    asked.set(key, { at: now(), answer });
    return answer;
  };
}
