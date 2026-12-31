/**
 * Runs `work` once at a time. Asked again while it runs, it runs once more afterwards, however often
 * it was asked: ten bookings in a second are then two reads and not ten. The answer comes when a run
 * that began after the question is done.
 */
export function oneAtATime(work: () => Promise<void>): () => Promise<void> {
  let running: Promise<void> | null = null;
  let next: Promise<void> | null = null;

  const start = (): Promise<void> => {
    next = null;
    running = work().finally(() => {
      running = null;
    });
    return running;
  };

  return () => (running ? (next ??= running.catch(() => {}).then(start)) : start());
}
