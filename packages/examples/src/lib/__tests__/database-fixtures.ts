import { spyOn } from "bun:test";
import { dirname } from "node:path";
import { openDatabase } from "../database";
import { storeName } from "../move-files";

// What a store has on the disk, for the tests that look at it or damage it. `path` is where it once had
// its file.

const databaseAt = (path: string) => openDatabase(dirname(path));

export const rowsOnDisk = (path: string): unknown[] => databaseAt(path).all(storeName(path)).map(([, row]) => row);
export const textOnDisk = (path: string): string => JSON.stringify(databaseAt(path).all(storeName(path)));
export const putOnDisk = (path: string, id: string, row: unknown): void => void databaseAt(path).change(storeName(path), [[id, row]], []);

/** Every row of the store after `how`. */
export function changeOnDisk(path: string, how: (row: Record<string, unknown>) => unknown): void {
  const rows = databaseAt(path).all(storeName(path));
  databaseAt(path).change(storeName(path), rows.map(([id, row]) => [id, how({ ...(row as object) })]), []);
}

/** `work` while every write fails, as on a full disk. */
export async function withFullDisk(path: string, work: () => void | Promise<void>): Promise<void> {
  const full = spyOn(databaseAt(path), "change").mockImplementation(() => {
    throw new Error("database or disk is full");
  });
  try {
    await work();
  } finally {
    full.mockRestore();
  }
}
