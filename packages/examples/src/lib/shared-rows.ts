import { statSync } from "node:fs";

/**
 * A store's rows, read again whenever another process has written its file.
 *
 * A store loads its file once and then writes its own copy over it. That is right for the one process
 * there is, except in the seconds when a new container has started and the old one is still finishing:
 * without this, the first thing the new one writes takes back everything the old one did since.
 */
export interface SharedRows<V> {
  /** As they are now. Whoever writes them changes a copy, and writes it before anything else can run. */
  now(): ReadonlyMap<string, V>;
  /** The file has just been written with these. */
  wrote(rows: ReadonlyMap<string, V>): void;
}

/** `read` answers null for a file that cannot be read; the rows from before stay then. */
export function sharedRows<V>(path: string, read: () => ReadonlyMap<string, V> | null): SharedRows<V> {
  const stamp = (): string | null => {
    const file = statSync(path, { bigint: true, throwIfNoEntry: false });
    return file ? `${file.ino} ${file.mtimeNs} ${file.size}` : null;
  };
  const last: { rows: ReadonlyMap<string, V>; stamp: string | null } = { rows: new Map(), stamp: null };
  return {
    now() {
      const there = stamp();
      // A file that is gone takes nothing with it: the next change writes it again.
      if (there !== null && there !== last.stamp) {
        last.rows = read() ?? last.rows;
        last.stamp = there;
      }
      return last.rows;
    },
    wrote(rows) {
      last.rows = rows;
      last.stamp = stamp();
    },
  };
}
