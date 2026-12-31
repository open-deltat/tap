import type { Database, Entry } from "./database";
import { databaseOf, moveFiles, storeName, type StoreFile } from "./move-files";

/** The part of the database that is one store's. `path` is where the store had its JSON file. */
export interface Table {
  /** What `question` finds, or `none` where nothing was ever written. */
  ask<T>(question: (database: Database, name: string) => T, none: T): T;
  /** All of it or none, and on the disk when this returns. Returns how many were removed. */
  change(put: readonly (readonly [string, unknown])[], remove?: readonly string[]): number;
  /** Higher after every change to this store, by one, and after any change that another process makes. */
  stamp(): number;
  /** Do `work` while no other process writes: what it reads still holds when it writes. All it writes in this folder, or none. */
  alone<T>(work: () => T): T;
}

export function openTable(path: string, file: StoreFile): Table {
  const store = { path, file };
  const name = storeName(path);
  const found: { database: Database | null } = { database: null };
  // Looked for when it is needed, and not when the store is opened: `next build` opens the stores too.
  const database = () => (found.database ??= databaseOf(store));
  const ask: Table["ask"] = (question, none) => {
    const there = database();
    return there ? question(there, name) : none;
  };
  return {
    ask,
    change(put, remove = []) {
      if (put.length + remove.length === 0) return 0;
      if (!database()) moveFiles([store]);
      return ask((there) => there.change(name, put, remove), 0);
    },
    stamp: () => ask((there) => there.stamp(name), 0),
    alone(work) {
      if (!database()) moveFiles([store]);
      const there = database();
      return there ? there.inOneGo(work) : work();
    },
  };
}

/**
 * The rows of a store that grows with every booking, read from the database whenever they are asked
 * for. The other stores keep theirs in memory too (shared-rows.ts).
 */
export interface StoredRows<V> {
  get(id: string): V | undefined;
  all(): V[];
  /** Every row as it was written, also those that this version cannot read. */
  asWritten(): readonly Entry[];
  /** The rows whose `field` is one of `values`. */
  where(field: string, values: readonly string[]): V[];
  /** What is stored in `field`, each once, as it was written and not as `read` makes it. */
  valuesOf(field: string): string[];
  count(): number;
  countWhere(field: string, values: readonly string[]): number;
  change(put: readonly (readonly [string, V])[], remove?: readonly string[]): number;
  alone: Table["alone"];
}

/** `read` answers null for a row this version cannot read. It is left out then, and stays where it is. */
export function storedRows<V>(path: string, file: StoreFile, read: (row: unknown) => V | null): StoredRows<V> {
  const table = openTable(path, file);
  const readable = (rows: readonly (readonly [string, unknown])[]) => rows.flatMap(([, row]) => read(row) ?? []);
  const asWritten = () => table.ask((database, name) => database.all(name), []);
  return {
    get: (id) => read(table.ask((database, name) => database.get(name, id), undefined)) ?? undefined,
    all: () => readable(asWritten()),
    asWritten,
    where: (field, values) => readable(table.ask((database, name) => database.where(name, field, values), [])),
    valuesOf: (field) => table.ask((database, name) => database.valuesOf(name, field), []),
    count: () => table.ask((database, name) => database.count(name), 0),
    countWhere: (field, values) => table.ask((database, name) => database.countWhere(name, field, values), 0),
    change: table.change,
    alone: table.alone,
  };
}
