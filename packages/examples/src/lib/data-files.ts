import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

// Import this in server.ts before any store. Each store loads its file once and then writes its own
// copy over it, and several of them start empty when the file cannot be read. After a crash in the
// middle of a disk problem or a restore gone wrong, that would replace everybody's calendars with
// nothing at the first change. So the server does not start on a file it cannot read.

export function unreadableFiles(dir: string): string[] {
  const names = (() => {
    try {
      return readdirSync(dir).filter((name) => name.endsWith(".json"));
    } catch {
      return [];
    }
  })();
  return names.map((name) => join(dir, name)).filter((path) => {
    try {
      JSON.parse(readFileSync(path, "utf-8"));
      return false;
    } catch {
      return true;
    }
  });
}

const broken = unreadableFiles("./data");
if (broken.length > 0) {
  throw new Error(`Not starting, because these files cannot be read: ${broken.join(", ")}. Restore them from a backup, or move them away to start without what was in them.`);
}
