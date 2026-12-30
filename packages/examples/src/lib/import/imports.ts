import { z } from "zod";
import { readJsonFile, writeJsonFile } from "../json-file";
import { LABEL_KINDS } from "./source";
import { ChoicesSchema } from "./understand";

/**
 * Which old calendar became which calendars here, so that a newer reading finds them again.
 *
 * Whether a calendar is open is on the calendar (notOpenYet), not here. A link to an old calendar lets
 * anyone read it, and what is not copied has names in it, so all of that is kept only until the owner
 * switches over, and the link is never shown.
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
  /** What the old calendar calls a room, and the calendars or tables here that are taken with it. None where its owner left it out. One without a label takes everything. */
  parts: z.array(z.object({ label: z.string().nullable(), resourceIds: z.array(z.string()) })).min(1),
  wholeDays: z.enum(["close", "leave out"]),
  /** The answers a newer reading is read with. */
  zones: ChoicesSchema.shape.zones,
  together: ChoicesSchema.shape.together,
  notInTable: ChoicesSchema.shape.notInTable,
  link: z.string().nullable(),
  /** The same for the same source and choices, so that asking twice makes it once. */
  fingerprint: z.string(),
  /** The last day repeating entries were written out for. A newer reading goes as far, or every day would bring new ones. */
  until: z.string(),
  /** Whether anything repeats. */
  repeats: z.boolean(),
  /** Whether the owner picked that day. Then it only moves when they say so. */
  untilChosen: z.boolean(),
  readAt: z.number(),
  /** What was not surely understood, all of it, for the owner to see again before they open. */
  unsure: z.array(
    z.object({ when: z.string().nullable(), what: z.string(), in: z.string().nullable(), note: z.string().nullable(), reason: z.string(), copied: z.boolean(), day: z.string().nullable() })
  ),
  /** Every entry marked as free that its owner has seen, and what they said about its days. What it says is erased once they open. */
  free: z.array(
    z.object({
      id: z.string(),
      wholeDay: z.boolean(),
      choice: z.enum(["close", "open"]).nullable(),
      line: z.object({ when: z.string().nullable(), what: z.string(), in: z.string().nullable(), note: z.string().nullable() }).nullable(),
    })
  ),
});
export type ImportRecord = Readonly<z.infer<typeof ImportRecord>>;

export interface Imports {
  list(): ImportRecord[];
  get(id: string): ImportRecord | undefined;
  put(record: ImportRecord): void;
  delete(id: string): void;
}

const Stored = z.object({ rows: z.array(ImportRecord) });

export function openImports(path: string): Imports {
  const rows = new Map(readJsonFile(path, Stored, { rows: [] }).rows.map((r) => [r.id, r]));
  const flush = () => writeJsonFile(path, { rows: [...rows.values()] });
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
