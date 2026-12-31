/// <reference types="bun" />
import type { Database as Sqlite } from "bun:sqlite";
import { closeSync, existsSync, mkdirSync, openSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

/**
 * The SQLite file with everything this site knows that deltat does not (NOT-02): who has which
 * calendar, who booked, who may sign in. One table for each store, one row for each thing in it, so
 * that writing one booking costs the same however many there are.
 *
 * A row is the JSON that the store wrote. What a store keeps can grow without a change here, and the
 * store checks what it reads (stored-rows.ts, shared-rows.ts).
 *
 * What is written is on the disk when `change` returns. Two processes may have the file open, as they
 * do for the seconds in which a new container takes over from the old one.
 */

const DATABASE_FILE = "tap.sqlite";
/** How long a write waits for the other process to finish one. */
const WAIT_MS = 5_000;

export type Entry = readonly [id: string, row: unknown];

export interface Database {
  /** Whether this store is in here. Its file has been brought over then (move-files.ts). */
  has(store: string): boolean;
  /** `by`: the fields its rows are looked up by. */
  create(store: string, by: readonly string[]): void;
  /** In the order they were first written. */
  all(store: string): Entry[];
  get(store: string, id: string): unknown;
  /** The rows whose `field` is one of `values`. */
  where(store: string, field: string, values: readonly string[]): Entry[];
  /** What the rows have in `field`, each once. Read from the index alone. */
  valuesOf(store: string, field: string): string[];
  count(store: string): number;
  /** How many `where` would find. From the index alone. */
  countWhere(store: string, field: string, values: readonly string[]): number;
  /** All of it or none. A row that is there is replaced and keeps its place. Returns how many were removed. */
  change(store: string, put: readonly Entry[], remove: readonly string[]): number;
  /** All that `work` changes, or none. Other processes wait. */
  inOneGo<T>(work: () => T): T;
  /** Higher after every change to this store, by one, and after any change that another process makes. */
  stamp(store: string): number;
  /**
   * Write what is new into the main file and empty the file beside it. What was deleted is on the disk
   * until then, and somebody who asked to be forgotten is only gone afterwards.
   */
  tidy(): void;
  /** Throws where the file is damaged. */
  check(): void;
}

const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** Asked for when it is needed, because `next build` runs under Node and only the site itself under Bun. */
function sqliteOfBun(): typeof import("bun:sqlite") {
  const found: unknown = process.getBuiltinModule("bun:sqlite");
  if (!found) throw new Error("The site has to be run with Bun: its database comes with it.");
  return found as typeof import("bun:sqlite");
}

/** SQLite does not wait here by itself when another process is making the same database. */
function turnOnWal(sqlite: Sqlite): void {
  const until = Date.now() + WAIT_MS;
  for (;;) {
    try {
      return void sqlite.run("PRAGMA journal_mode = WAL");
    } catch (err) {
      if (!(err instanceof Error && "code" in err && err.code === "SQLITE_BUSY") || Date.now() > until) throw err;
      Bun.sleepSync(10);
    }
  }
}

function open(file: string): Database {
  // Made here, because SQLite would make one that everybody on the computer can read.
  closeSync(openSync(file, "a", 0o600));
  const { ino } = statSync(file);
  const sqlite: Sqlite = new (sqliteOfBun().Database)(file);
  sqlite.run(`PRAGMA busy_timeout = ${WAIT_MS}`);
  turnOnWal(sqlite);
  sqlite.run("PRAGMA synchronous = FULL");
  sqlite.run("PRAGMA secure_delete = ON");
  /** How often each store was changed here. SQLite counts only what other connections change. */
  const changes = new Map<string, number>();

  const field = (name: string) => `row ->> '$.${name}'`;
  const entries = (sql: string, ...values: string[]): Entry[] => sqlite.query<{ id: string; row: string }, string[]>(sql).all(...values).map(({ id, row }) => [id, JSON.parse(row)]);
  /**
   * Other processes wait. Written into a file that is not at its place any more, a booking would be gone
   * with the next start, so that is asked once nobody else can write: demo/scripts/back-to-files.ts takes
   * the file away in such a moment.
   */
  const alone = <T>(work: () => T): T =>
    sqlite
      .transaction(() => {
        if (statSync(file, { throwIfNoEntry: false })?.ino !== ino) throw new Error(`${file} was removed or replaced while the site was running. Restart the site.`);
        return work();
      })
      .immediate();

  return {
    has: (store) => sqlite.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(store) !== null,
    create(store, by) {
      sqlite.run(`CREATE TABLE IF NOT EXISTS ${quoted(store)} (n INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, row TEXT NOT NULL)`);
      by.forEach((name) => sqlite.run(`CREATE INDEX IF NOT EXISTS ${quoted(`${store} by ${name}`)} ON ${quoted(store)} (${field(name)})`));
    },
    all: (store) => entries(`SELECT id, row FROM ${quoted(store)} ORDER BY n`),
    get(store, id) {
      const found = sqlite.query<{ row: string }, [string]>(`SELECT row FROM ${quoted(store)} WHERE id = ?`).get(id);
      return found ? JSON.parse(found.row) : undefined;
    },
    where: (store, name, values) => entries(`SELECT id, row FROM ${quoted(store)} WHERE ${field(name)} IN (SELECT value FROM json_each(?)) ORDER BY n`, JSON.stringify(values)),
    valuesOf: (store, name) =>
      sqlite.query<{ value: string }, []>(`SELECT DISTINCT ${field(name)} AS value FROM ${quoted(store)} WHERE ${field(name)} IS NOT NULL`).all().map(({ value }) => value),
    count: (store) => sqlite.query<{ n: number }, []>(`SELECT count(*) AS n FROM ${quoted(store)}`).get()?.n ?? 0,
    countWhere: (store, name, values) =>
      sqlite.query<{ n: number }, [string]>(`SELECT count(*) AS n FROM ${quoted(store)} WHERE ${field(name)} IN (SELECT value FROM json_each(?))`).get(JSON.stringify(values))?.n ?? 0,
    change(store, put, remove) {
      const removing = sqlite.query(`DELETE FROM ${quoted(store)} WHERE id = ?`);
      const putting = sqlite.query(`INSERT INTO ${quoted(store)} (id, row) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET row = excluded.row`);
      const removed = alone(() => {
        const gone = remove.reduce((n, id) => n + removing.run(id).changes, 0);
        put.forEach(([id, row]) => putting.run(id, JSON.stringify(row)));
        return gone;
      });
      changes.set(store, (changes.get(store) ?? 0) + 1);
      return removed;
    },
    inOneGo(work) {
      const before = new Map(changes);
      try {
        return alone(work);
      } catch (err) {
        // What `work` changed is taken back on the disk. Whoever remembers it reads again (shared-rows.ts).
        for (const [store, n] of changes) if (before.get(store) !== n) changes.set(store, n + 1);
        throw err;
      }
    },
    stamp: (store) => (sqlite.query<{ data_version: number }, []>("PRAGMA data_version").get()?.data_version ?? 0) + (changes.get(store) ?? 0),
    tidy: () => void sqlite.query("PRAGMA wal_checkpoint(TRUNCATE)").all(),
    check() {
      const [found] = sqlite.query<{ quick_check: string }, []>("PRAGMA quick_check(1)").all();
      if (found?.quick_check !== "ok") throw new Error(found?.quick_check);
    },
  };
}

// One for each file and process, on globalThis for the registry's reason (public-registry.ts).
const shared = globalThis as typeof globalThis & { __deltatDatabases?: Map<string, Database> };
const opened = (shared.__deltatDatabases ??= new Map());

/** A build runs the site's code to look at its pages. It must neither need the records nor make any. */
export const isBuilding = () => process.env.NEXT_PHASE === "phase-production-build";

export const databasePath = (folder: string): string => join(resolve(folder), DATABASE_FILE);

/** The database in this folder, or null where there is none yet. */
export function findDatabase(folder: string): Database | null {
  return !isBuilding() && existsSync(databasePath(folder)) ? openDatabase(folder) : null;
}

/** The database in this folder, made if there is none. */
export function openDatabase(folder: string): Database {
  if (isBuilding()) throw new Error("Nothing is kept while the site is being built.");
  const file = databasePath(folder);
  const there = opened.get(file);
  if (there) return there;
  mkdirSync(folder, { recursive: true });
  const database = open(file);
  opened.set(file, database);
  return database;
}
