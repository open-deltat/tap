import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { z } from "zod";
import { temporaryName } from "./temporary-name";

/** The file's content, or `empty` when there is no file. One that is there but unreadable throws: going on without it would overwrite it. */
export function readJsonFile<T>(path: string, schema: z.ZodType<T>, empty: T): T {
  if (!existsSync(path)) return empty;
  const parsed = schema.safeParse(JSON.parse(readFileSync(path, "utf-8")));
  if (!parsed.success) throw new Error(`${path} cannot be read. Restore it from a backup, or move it away to start empty.`);
  return parsed.data;
}

/** Sibling, then rename, so that a crash or a full disk leaves the old file. Readable by this user only. */
export function writeJsonFile(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = temporaryName(path);
  writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
  renameSync(tmp, path);
}
