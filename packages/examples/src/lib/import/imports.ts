import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import { LABEL_KINDS } from "./source";
import { ChoicesSchema } from "./understand";

/**
 * Which old calendar became which calendars here, so that a newer export finds them again.
 *
 * Whether a calendar is open, and from when, is on the calendar (notOpenYet), not here. A link to an
 * old calendar lets anyone read it, so it is kept only while it is still needed, and never shown.
 *
 * One file, one process, like the registry beside it.
 */
const ImportRecord = z.object({
  id: z.string(),
  owner: z.string(),
  createdAt: z.number(),
  name: z.string(),
  /** The calendars it made: several, or one with a plan. */
  calendarIds: z.array(z.string()).min(1),
  zone: z.string(),
  by: z.enum(LABEL_KINDS).nullable(),
  /** What the old calendar calls each, and the calendar or table it became. One without a label takes everything. */
  parts: z.array(z.object({ label: z.string().nullable(), resourceId: z.string() })).min(1),
  wholeDays: z.enum(["close", "leave out"]),
  csv: ChoicesSchema.shape.csv,
  link: z.string().nullable(),
  /** The same for the same source and choices, so that asking twice makes it once. */
  fingerprint: z.string(),
  bookings: z.number(),
  unreadable: z.number(),
  lastRead: z.object({ at: z.number(), problem: z.string().nullable() }),
});
export type ImportRecord = Readonly<z.infer<typeof ImportRecord>>;

export interface Imports {
  list(): ImportRecord[];
  get(id: string): ImportRecord | undefined;
  put(record: ImportRecord): void;
  delete(id: string): void;
}

function load(path: string): ImportRecord[] {
  if (!existsSync(path)) return [];
  const rows = z.object({ rows: z.array(z.unknown()) }).parse(JSON.parse(readFileSync(path, "utf-8"))).rows;
  return rows.flatMap((row) => {
    const parsed = ImportRecord.safeParse(row);
    if (!parsed.success) console.error("an import could not be read and is left out");
    return parsed.success ? [parsed.data] : [];
  });
}

export function openImports(path: string): Imports {
  const rows = new Map(load(path).map((r) => [r.id, r]));
  // Sibling then rename, so a crash mid-write cannot truncate the file.
  const flush = (): void => {
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.tmp`;
    writeFileSync(tmp, JSON.stringify({ rows: [...rows.values()] }));
    renameSync(tmp, path);
  };
  return {
    list: () => [...rows.values()],
    get: (id) => rows.get(id),
    put(record) {
      rows.set(record.id, record);
      flush();
    },
    delete(id) {
      if (rows.delete(id)) flush();
    },
  };
}
