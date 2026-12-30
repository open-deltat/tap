import { randomUUID } from "node:crypto";
import { readdirSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/** Not the process id: in two containers on the same folder, both can be process 1. */
const RUN = randomUUID();
const LEFT_BEHIND_MS = 60_000;
const tidied = new Set<string>();

/** Delete what a process that died was writing for this file, because it can have names in it. */
export function deleteLeftBehind(path: string): void {
  for (const name of readdirSync(dirname(path))) {
    if (!name.startsWith(`${basename(path)}.`) || !name.endsWith(".tmp")) continue;
    const left = join(dirname(path), name);
    const file = statSync(left, { throwIfNoEntry: false });
    if (file?.isFile() && file.mtimeMs < Date.now() - LEFT_BEHIND_MS) rmSync(left, { force: true });
  }
}

/**
 * Where a store writes its file before it renames it. Each process has a name of its own: while a new
 * container takes over from an old one both write, and with one name the first to rename takes the
 * file from under the other.
 */
export function temporaryName(path: string): string {
  if (!tidied.has(path)) {
    tidied.add(path);
    deleteLeftBehind(path);
  }
  return `${path}.${RUN}.tmp`;
}
