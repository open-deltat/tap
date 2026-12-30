import { createHash } from "node:crypto";
import { mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Whose imports are being worked on at this moment.
 *
 * Half a copy looks the same whether it is still running or was cut off, and the one is to be left
 * alone and the other removed. While a new container takes over from an old one, the one that runs can
 * be in the other process. So whoever works on an import touches a file every second, and a file that
 * nobody touches any more was left by a process that died.
 */
export interface Underway {
  /** One at a time for each owner. */
  during<T>(owner: string, work: () => Promise<T>): Promise<T>;
  isBusy(owner: string): boolean;
  /** Wait for another process that works on it. False if it still does. */
  untilFree(owner: string): Promise<boolean>;
}

const BEAT_MS = 1_000;
/** A process that reads a large file can miss a beat or two. */
const DEAD_AFTER_MS = 5_000;
const LOOK_EVERY_MS = 200;

export function openUnderway(folder: string): Underway {
  const here = new Set<string>();
  // Not the owner's id, which can have an address in it.
  const fileOf = (owner: string) => join(folder, createHash("sha256").update(owner).digest("hex"));
  const isElsewhere = (owner: string): boolean => {
    const touched = statSync(fileOf(owner), { throwIfNoEntry: false })?.mtimeMs;
    return !here.has(owner) && touched !== undefined && Math.abs(Date.now() - touched) < DEAD_AFTER_MS;
  };
  return {
    async during(owner, work) {
      const file = fileOf(owner);
      const touch = () => {
        mkdirSync(folder, { recursive: true });
        writeFileSync(file, "");
      };
      touch();
      here.add(owner);
      const beat = setInterval(() => {
        try {
          touch();
        } catch (err) {
          console.error("an import could not show that it is still running:", err instanceof Error ? err.message : "unknown error");
        }
      }, BEAT_MS);
      try {
        return await work();
      } finally {
        clearInterval(beat);
        here.delete(owner);
        rmSync(file, { force: true });
      }
    },
    isBusy: (owner) => here.has(owner) || isElsewhere(owner),
    async untilFree(owner) {
      const giveUp = Date.now() + DEAD_AFTER_MS + BEAT_MS;
      while (isElsewhere(owner)) {
        if (Date.now() > giveUp) return false;
        await new Promise((resolve) => setTimeout(resolve, LOOK_EVERY_MS));
      }
      return true;
    },
  };
}
