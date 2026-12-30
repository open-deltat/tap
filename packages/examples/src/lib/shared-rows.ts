import { mkdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { temporaryName } from "./temporary-name";

/**
 * A store's rows, in a file that another process may write as well.
 *
 * A store loads its file once and then writes its own copy over it. That is right for the one process
 * there is, except in the seconds when a new container has started and the old one is still finishing:
 * without this, the first thing the new one writes takes back everything the old one did since.
 */
export interface SharedRows<V> {
  /** As they are now. The next call can have other rows: another process does not wait for this one. */
  now(): ReadonlyMap<string, V>;
  /**
   * Write `next`, a changed copy of `from`, the rows that `now()` gave. What another process wrote since
   * then stays: only what differs between the two goes on top of it. A row that is only in `from` was
   * deleted here, so `from` is what the copy was made of, not what `now()` says later.
   */
  write(from: ReadonlyMap<string, V>, next: ReadonlyMap<string, V>): void;
}

export interface SharedFile<V> {
  /** Null for a file that cannot be read; the rows from before stay then. */
  read(): ReadonlyMap<string, V> | null;
  content(rows: ReadonlyMap<string, V>): unknown;
  /** Who can read the file, where that is not everybody on the machine. */
  readonly mode?: number;
}

export function sharedRows<V>(path: string, { read, content, mode }: SharedFile<V>): SharedRows<V> {
  /** The same before and after a rename. */
  const stamp = (of: string): string | null => {
    const file = statSync(of, { bigint: true, throwIfNoEntry: false });
    return file ? `${file.ino} ${file.mtimeNs} ${file.size}` : null;
  };
  const last: { rows: ReadonlyMap<string, V>; stamp: string | null } = { rows: new Map(), stamp: null };
  return {
    now() {
      const there = stamp(path);
      // A file that is gone takes nothing with it: the next change writes it again.
      if (there !== null && there !== last.stamp) {
        last.rows = read() ?? last.rows;
        last.stamp = there;
      }
      return last.rows;
    },
    // Sibling, then rename, so that a crash or a full disk leaves the old file. The rows change here only
    // once they are on the disk: after a write that failed, both have what was there before.
    write(from, next) {
      mkdirSync(dirname(path), { recursive: true });
      const tmp = temporaryName(path);
      const mine = { rows: next, onTopOf: from === last.rows ? last.stamp : "older rows" };
      for (;;) {
        writeFileSync(tmp, JSON.stringify(content(mine.rows)), { mode });
        const written = stamp(tmp);
        const there = alone(path, () => {
          const found = stamp(path);
          const isAsRead = found === null || found === mine.onTopOf;
          if (isAsRead) renameSync(tmp, path);
          return isAsRead ? null : found;
        });
        if (there === null) {
          last.rows = mine.rows;
          last.stamp = written;
          return;
        }
        const theirs = read();
        mine.rows = theirs === null ? next : changedOnTop(theirs, from, next);
        mine.onTopOf = there;
      }
    },
  };
}

const LOCK_MS = 1000;
const never = new Int32Array(new SharedArrayBuffer(4));

/** One process at a time. It takes well under a millisecond, so one that has it for a second died with it. */
function alone<T>(path: string, work: () => T): T {
  const lock = `${path}.lock`;
  const until = Date.now() + LOCK_MS;
  while (!isMade(lock) && Date.now() < until) Atomics.wait(never, 0, 0, 1);
  try {
    return work();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

/** Of two that make the same folder, one is told that it is there already. */
function isMade(folder: string): boolean {
  try {
    mkdirSync(folder);
    return true;
  } catch (e) {
    if (e instanceof Error && "code" in e && e.code === "EEXIST") return false;
    throw e;
  }
}

/** `theirs` with what was changed between `before` and `next`. A row that was not touched is the same object in both. */
function changedOnTop<V>(theirs: ReadonlyMap<string, V>, before: ReadonlyMap<string, V>, next: ReadonlyMap<string, V>): ReadonlyMap<string, V> {
  const rows = new Map(theirs);
  for (const id of before.keys()) if (!next.has(id)) rows.delete(id);
  for (const [id, row] of next) if (before.get(id) !== row) rows.set(id, row);
  return rows;
}
