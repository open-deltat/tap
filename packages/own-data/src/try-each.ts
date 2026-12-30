/** Tries every item before it throws, so that one that always fails cannot keep the others waiting for ever. */
export async function tryEach<T>(items: readonly T[], fn: (item: T) => Promise<void>): Promise<void> {
  const errors: unknown[] = [];
  for (const item of items) await fn(item).catch((err: unknown) => errors.push(err));
  if (errors.length > 0) throw new AggregateError(errors, `${errors.length} of ${items.length} failed`);
}
