import type { z } from "zod";
import type { Entry } from "./database";
import type { StoreFile } from "./move-files";
import { openTable } from "./stored-rows";

/**
 * A store's rows in memory, read again whenever another process has written to the database.
 *
 * For the seconds when a new container has started and the old one is still finishing: without this, the
 * one would not see what the other does.
 */
export interface SharedRows<V> {
  /** As they are now. Copy them before you go through them and change some. */
  now(): ReadonlyMap<string, V>;
  /** All of it or none, and on the disk when this returns. After a write that failed, both have what was there before. */
  change(put: readonly (readonly [string, V])[], remove?: readonly string[]): void;
  /** The same in memory only, for what still counts when the disk cannot be written to. */
  remember(put: readonly (readonly [string, V])[], remove?: readonly string[]): void;
  /**
   * What `work` reads and changes, here and in the other stores of this database, as one step that no
   * other process gets into. Throws where nothing was ever written.
   */
  inOneGo<T>(work: () => T): T;
}

/** For a store that must not go on without one of its rows. */
export function readStrictly<T>(path: string, schema: z.ZodType<T>, row: unknown): T {
  const parsed = schema.safeParse(row);
  if (!parsed.success) throw new Error(`What was in ${path} cannot be read from the database. Restore it from a backup.`);
  return parsed.data;
}

/**
 * `read` gets every row. It leaves out what it cannot read, or throws where the store must not go on
 * without it. `atRest` is how one is written down, where that is not the same.
 */
export function sharedRows<V>(path: string, file: StoreFile, read: (rows: readonly Entry[]) => Map<string, V>, atRest: (row: V) => unknown = (row) => row): SharedRows<V> {
  const table = openTable(path, file);
  const last: { rows: Map<string, V>; stamp: number | null } = { rows: new Map(), stamp: null };
  const current = () => {
    const stamp = table.stamp();
    if (stamp !== last.stamp) {
      last.rows = read(table.ask((database, name) => database.all(name), []));
      last.stamp = stamp;
    }
    return last.rows;
  };
  const remember: SharedRows<V>["remember"] = (put, remove = []) => {
    const rows = current();
    remove.forEach((id) => rows.delete(id));
    put.forEach(([id, row]) => rows.set(id, row));
  };
  return {
    now: current,
    remember,
    change(put, remove = []) {
      if (put.length + remove.length === 0) return;
      current();
      const alone = (last.stamp ?? 0) + 1;
      table.change(put.map(([id, row]) => [id, atRest(row)]), remove);
      // Nobody else changed anything meanwhile, so there is nothing to read again.
      if (table.stamp() === alone) last.stamp = alone;
      remember(put, remove);
    },
    inOneGo(work) {
      try {
        return table.ask((database) => () => database.inOneGo(work), () => {
          throw new Error(`Nothing was ever written to ${path}.`);
        })();
      } catch (err) {
        // What was changed is taken back on the disk, so it is read again.
        last.stamp = null;
        throw err;
      }
    },
  };
}
