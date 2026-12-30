import { existsSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { z } from "zod";
import { databasePath, findDatabase, isBuilding, openDatabase, type Database, type Entry } from "./database";
import { writeJsonFile } from "./json-file";
import { deleteLeftBehind, temporaryName } from "./temporary-name";

/**
 * Bringing over what the stores kept in one JSON file each, before there was a database.
 *
 * Whenever it is stopped, the next start goes on:
 *   1. The file is renamed into the folder `before-sqlite`, as `<name>.moving`. A note takes its place.
 *      An older version of the site does not start on that note, because it is no JSON. Without it, it
 *      would start with nothing.
 *   2. All of them are copied in one transaction. A store that has a table is in the database.
 *   3. `<name>.moving` becomes `<name>`, and stays there for good. A store that had no file gets its
 *      note now.
 *
 * An older version that is still running, while a new container takes over from it, knows nothing of
 * this. At its next change it writes its whole file again, over the note. What it changed since the
 * file was taken away is brought over as well (`bringOverLate`), and the file kept as `<name>.late`.
 */

export interface StoreFile {
  /** What was in the file, by id. Throws where the store cannot have written it. */
  readonly rowsOf: (file: unknown) => Entry[];
  /** The same file again, for going back to an older version (demo/scripts/back-to-files.ts). */
  readonly fileOf: (rows: readonly Entry[]) => unknown;
  /** The fields its rows are looked up by. */
  readonly by?: readonly string[];
  /** The site starts without what was in it when it cannot be read. */
  readonly mayBeLost?: true;
}
export interface Store {
  readonly path: string;
  readonly file: StoreFile;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

/**
 * A file with one list in it: `{ [list]: [...] }`, each thing with its own id. `strict` is for a store
 * that must not go on without one of them: then every one has to fit it.
 */
export const listFile = (list: string, id: string, { by, strict }: { by?: readonly string[]; strict?: z.ZodType } = {}): StoreFile => ({
  by,
  rowsOf(file) {
    const rows = isRecord(file) ? file[list] : undefined;
    if (!Array.isArray(rows)) throw new Error(`there is no list of ${list} in it`);
    if (strict) z.array(strict).parse(rows);
    return rows.flatMap((row: unknown): Entry[] => {
      const found = isRecord(row) ? row[id] : undefined;
      if (typeof found === "string") return [[found, row]];
      console.error(`One of the ${list} has no ${id}, and stays behind in the old file.`);
      return [];
    });
  },
  fileOf: (rows) => ({ version: 1, [list]: rows.map(([, row]) => row) }),
});

/** How long an older version may go on beside this one after the move. */
export const OVERLAP_MS = 3_600_000;

const KEPT_IN = "before-sqlite";
const NOTE_START = "This moved to tap.sqlite";
const NOTE = `${NOTE_START}, in the same folder. The file as it was is in the folder ${KEPT_IN}.
An older version of the site cannot read tap.sqlite and does not start.
How to go back to one: https://delt.at/docs/self-host#going-back-to-an-older-version
`;

/** What the store is called in the database. */
export const storeName = (path: string): string => basename(path, extname(path));

const read = ({ path, file }: Store, from = path): Entry[] => file.rowsOf(JSON.parse(readFileSync(from, "utf-8")));

/** Whether there is a file of an older version, and not our note. */
export function isOldFile(path: string): boolean {
  const there = statSync(path, { throwIfNoEntry: false });
  if (!there || there.size > 4_096) return there !== undefined;
  try {
    return !readFileSync(path, "utf-8").startsWith(NOTE_START);
  } catch (err) {
    if (existsSync(path)) throw err;
    return false;
  }
}

/** Whether `read` fails on an old file that is still there: another process that starts may be moving it. */
export function isDamaged(path: string, read: () => unknown): boolean {
  if (!isOldFile(path)) return false;
  try {
    read();
    return false;
  } catch {
    return isOldFile(path);
  }
}

/** All of it at once and never over another file: an empty one would look like an old file that is damaged. */
function leaveNote(path: string): void {
  if (existsSync(path)) return;
  const whole = temporaryName(path);
  writeFileSync(whole, NOTE);
  try {
    linkSync(whole, path);
  } catch (err) {
    // Another process has left one, or the older version has just written its file again.
    if (!existsSync(path)) throw err;
  }
  rmSync(whole);
}

function placesOf(path: string) {
  const kept = join(dirname(path), KEPT_IN, basename(path));
  return { kept,moving: `${kept}.moving`, arriving: `${kept}.arriving`, late: `${kept}.late` };
}

/** Another process that starts at the same moment may have done it. */
function renameIfThere(from: string, to: string): void {
  try {
    renameSync(from, to);
  } catch (err) {
    if (existsSync(from)) throw err;
  }
}

function takeAway(path: string, to: string): void {
  mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
  renameSync(path, to);
  leaveNote(path);
}

function bringOver(database: Database, store: Store): void {
  const { path, file } = store;
  const { kept, late, moving } = placesOf(path);
  if (!existsSync(moving)) {
    if (isOldFile(path)) {
      // From a move whose database is gone. This file is newer.
      for (const old of [kept, late]) if (existsSync(old)) renameSync(old, `${old}.${Math.trunc(statSync(old).mtimeMs)}`);
      takeAway(path, moving);
    } else if (existsSync(path) || existsSync(kept)) {
      // Our note comes after the database, so without it this was not cut off: the database is lost.
      throw new Error(`${databasePath(dirname(path))} is missing or not the right one: ${path} was moved into it, and is not in there. Restore it from a backup.`);
    }
  }
  database.create(storeName(path), file.by ?? []);
  if (existsSync(moving)) database.change(storeName(path), read(store, moving), []);
}

/** What an older version that was still running has changed in its file since the file was taken away. */
export function bringOverLate(store: Store): void {
  const { path } = store;
  const { kept, arriving, late } = placesOf(path);
  if (!existsSync(arriving) && !isOldFile(path)) return;
  // Where the store has no table yet, this brings the file over as a whole.
  const database = databaseOf(store) ?? openDatabase(dirname(path));
  const name = storeName(path);
  database.inOneGo(() => {
    if (!existsSync(arriving)) {
      if (!isOldFile(path)) return;
      // Then it was not finishing its last requests but working alone, and both know things the other does not.
      if (existsSync(kept) && statSync(path).mtimeMs > statSync(kept).ctimeMs + OVERLAP_MS) {
        throw new Error(`Not starting, because an older version of the site has written ${path} after everything moved to ${databasePath(dirname(path))}. Move that file away to go on with what is in the database.`);
      }
      read(store);
      takeAway(path, arriving);
    }
    const last = [late, kept].find((p) => existsSync(p));
    const before = new Map((last === undefined ? [] : read(store, last)).map(([id, row]) => [id, JSON.stringify(row)]));
    const after = new Map(read(store, arriving));
    const changed = [...after].filter(([id, row]) => JSON.stringify(row) !== before.get(id));
    const gone = [...before.keys()].filter((id) => !after.has(id));
    if (changed.length + gone.length === 0) return;
    database.change(name, changed, gone);
    console.log(`${path}: an older version was still running. Brought over ${changed.length} changed and ${gone.length} deleted.`);
  });
  renameIfThere(arriving, late);
}

/** Bring over the files of these stores, those that are not in the database yet. Nothing is touched when one of them cannot be read. */
export function moveFiles(stores: readonly Store[]): void {
  const damaged = stores.filter((store) => isDamaged(store.path, () => read(store)));
  const inTheWay = damaged.filter(({ file }) => !file.mayBeLost).map(({ path }) => path);
  if (inTheWay.length > 0) {
    throw new Error(`Not starting, because these files cannot be read: ${inTheWay.join(", ")}. Restore them from a backup, or move them away to start without what was in them.`);
  }
  for (const { path } of damaged) {
    renameSync(path, `${path}.unreadable`);
    console.error(`${path} could not be read. What was in it is in ${path}.unreadable now.`);
  }
  for (const [folder, here] of Map.groupBy(stores, ({ path }) => dirname(path))) {
    const database = openDatabase(folder);
    database.inOneGo(() => here.filter(({ path }) => !database.has(storeName(path))).forEach((store) => bringOver(database, store)));
    for (const store of here) {
      const { moving, kept } = placesOf(store.path);
      if (existsSync(moving)) renameIfThere(moving, kept);
      leaveNote(store.path);
      deleteLeftBehind(store.path);
      bringOverLate(store);
    }
  }
}

/**
 * Write everything back into the files that an older version reads, and put the database aside. Returns
 * where it is now. Stopped before the end, it can be run again, and no older version starts before that:
 * the files it has not come to are still notes.
 */
export function moveBack(stores: readonly Store[]): string[] {
  return [...Map.groupBy(stores, ({ path }) => dirname(path))].flatMap(([folder, here]) => {
    const database = findDatabase(folder);
    if (!database) return [];
    const aside = join(folder, `sqlite-until-${new Date().toISOString().replaceAll(":", "")}`);
    // The database first. Without the file beside it that has the last changes, it would be one from a while ago.
    const parts = ["", "-wal", "-shm"].map((part) => `${databasePath(folder)}${part}`);
    try {
      // A site that is still running waits, and then cannot write any more. Nothing it confirms is lost.
      database.inOneGo(() => {
        for (const { path, file } of here) {
          if (database.has(storeName(path))) writeJsonFile(path, file.fileOf(database.all(storeName(path))));
        }
        mkdirSync(aside);
        parts.forEach((part) => renameIfThere(part, join(aside, basename(part))));
      });
    } catch (err) {
      // On a Mac, SQLite says at the end that its file is gone. That was the point, and there was nothing to write.
      if (parts.some((part) => existsSync(part))) throw err;
    }
    renameIfThere(join(folder, KEPT_IN), join(aside, KEPT_IN));
    return [aside];
  });
}

/** The database this store is in, with its file brought over. Null where there is neither: nothing was ever written. */
export function databaseOf(store: Store): Database | null {
  const { path } = store;
  const database = findDatabase(dirname(path));
  if (database?.has(storeName(path))) return database;
  if (isBuilding() || (!database && !existsSync(path))) return null;
  moveFiles([store]);
  return openDatabase(dirname(path));
}
