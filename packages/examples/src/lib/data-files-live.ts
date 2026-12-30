import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { databasePath, findDatabase } from "./database";
import { dataFiles, movedStores, unreadableFiles } from "./data-files";
import { bringOverLate, moveFiles, OVERLAP_MS } from "./move-files";

// Import this in server.ts before any store. A store that starts empty because it cannot be read would
// replace everybody's calendars with nothing at the first change. So after a crash in the middle of a
// disk problem, or a restore gone wrong, the server does not start.

const TIDY_EVERY_MS = 60_000;

const broken = unreadableFiles(dataFiles(process.env));
if (broken.length > 0) {
  throw new Error(`Not starting, because these files cannot be read: ${broken.join(", ")}. Restore them from a backup, or move them away to start without what was in them.`);
}

const stores = movedStores(process.env);
const folders = [...new Set(stores.map(({ path }) => dirname(path)))];
/** Whether anything was ever kept there. A site that is new makes its database with the first thing it keeps. */
const inUse = (folder: string): boolean => existsSync(databasePath(folder)) || stores.some(({ path }) => dirname(path) === folder && existsSync(path));
for (const folder of folders) {
  try {
    findDatabase(folder)?.check();
  } catch (err) {
    throw new Error(`Not starting, because ${databasePath(folder)} cannot be read. Restore it from a backup.`, { cause: err });
  }
}
moveFiles(stores.filter(({ path }) => inUse(dirname(path))));

const quietly = (what: string, work: () => void) => () => {
  try {
    work();
  } catch (err) {
    console.error(`${what}: ${String(err)}`);
  }
};

// The version before the database may still be finishing its last requests in the old container.
const late = setInterval(
  quietly("What an older version still wrote could not be brought over", () => stores.forEach(bringOverLate)),
  1_000
).unref();
setTimeout(() => clearInterval(late), OVERLAP_MS).unref();

setInterval(
  quietly("The database could not be tidied up", () => folders.forEach((folder) => findDatabase(folder)?.tidy())),
  TIDY_EVERY_MS
).unref();
