import { z } from "zod";
import { readJsonFile } from "../json-file";
import { sharedRows } from "../shared-rows";
import { LABEL_KINDS } from "./source";
import { ChoicesSchema } from "./understand";
import type { UnsureLine } from "./unsure";

/**
 * Which old calendar became which calendars here, so that a newer reading finds them again.
 *
 * A record here is what makes an import: it is written once, when everything is copied. Calendars that
 * are "loading" without one were cut off and go; those with one are finished.
 *
 * Whether a calendar is open is on the calendar (notOpenYet), not here. A link to an old calendar lets
 * anyone read it, and what is not copied has names in it, so all of that is kept only until the owner
 * switches over, and the link is never shown. What entries say goes after 30 days in any case.
 *
 * One file, one process, like the registry beside it.
 */
const Line = z.object({ when: z.string().nullable(), what: z.string(), in: z.string().nullable(), note: z.string().nullable() });
const ImportRecord = z.object({
  id: z.string(),
  owner: z.string(),
  createdAt: z.number(),
  name: z.string(),
  /** The calendars it made: several, or one with a plan. */
  calendarIds: z.array(z.string()).min(1),
  /** Written before the first of its calendars opens or is deleted, so that a restart in between goes on with the others. */
  doing: z.enum(["opening", "undoing"]).nullable(),
  /** What its owner said yes to last: the differences, their answers and the old calendar, as one hash. The same yes again, after an answer that got lost, is done already. */
  saidYesTo: z.string().nullable(),
  zone: z.string(),
  by: z.enum(LABEL_KINDS).nullable(),
  /** What the old calendar calls a room, and the calendars or tables here that are taken with it. None where its owner left it out. One without a label takes everything. */
  parts: z.array(z.object({ label: z.string().nullable(), resourceIds: z.array(z.string()) })).min(1),
  wholeDays: z.enum(["close", "leave out"]),
  /** The answers a newer reading is read with. */
  zones: ChoicesSchema.shape.zones,
  together: ChoicesSchema.shape.together,
  notInTable: ChoicesSchema.shape.notInTable,
  /** Whether it came from an export from Δt (lib/export), which is only compared with a newer one of those. */
  ours: z.boolean().optional(),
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
  /** What became of the rows of a table that an assistant read. */
  oldRows: z.object({ total: z.number(), copied: z.number(), bookings: z.number() }).nullable(),
  /** What was not surely understood, all of it, for the owner to see again before they open. */
  unsure: z.array(Line.extend({ reason: z.string(), copied: z.boolean(), day: z.string().nullable(), row: z.number().optional() })),
  /** Every entry marked as free that its owner has seen, and what they said about its days. What it says is erased once they open. */
  free: z.array(
    z.object({
      id: z.string(),
      wholeDay: z.boolean(),
      choice: z.enum(["close", "open"]).nullable(),
      line: Line.nullable(),
    })
  ),
  /** The bookings that name no room and got one that was free (`keyOf`), for the owner to see again before they open. */
  guessed: z.array(z.string()),
  /** Whether what its entries say is deleted already, because nobody switched over. */
  textDeleted: z.boolean(),
});
export type ImportRecord = Readonly<z.infer<typeof ImportRecord>>;

export interface Imports {
  list(): ImportRecord[];
  put(record: ImportRecord): void;
  delete(id: string): void;
  /** For somebody who wants to be forgotten: delete what every entry says that has this email address or name in it. When it was and why it was not copied stay, for the owner. Returns how many. */
  erase(said: string): number;
}

const Stored = z.object({ rows: z.array(ImportRecord) });

const DELETED = "Text deleted";
const WHY_DELETED = "was left out by your assistant, and its reason is deleted";

/** The record without what those of its entries say that `isMeant` picks. How many there are stays, and the owner is asked to say that number. */
function withoutText(record: ImportRecord, isMeant: (text: string) => boolean): { readonly record: ImportRecord; readonly deleted: number } {
  const count = { deleted: 0 };
  const cleaned = <L extends z.infer<typeof Line>>(line: L, more: readonly string[] = []): L => {
    if (![line.what, line.in, line.note, ...more].some((text) => text !== null && isMeant(text))) return line;
    count.deleted += 1;
    return { ...line, what: DELETED, in: null, note: null };
  };
  /** A row of a table has its reason in an assistant's words, and those can name somebody. All other reasons are ours. */
  const cleanedUnsure = (line: UnsureLine): UnsureLine => {
    if (line.row === undefined) return cleaned(line);
    const without = cleaned(line, [line.reason]);
    return without === line ? line : { ...without, what: `Row ${line.row}: text deleted`, reason: WHY_DELETED };
  };
  const cleanedRecord = {
    ...record,
    unsure: record.unsure.map(cleanedUnsure),
    free: record.free.map((f) => (f.line === null ? f : { ...f, line: cleaned(f.line) })),
    // Also in `unsure`, and counted there.
    notInTable: record.notInTable?.split("\n").map((line) => (line.trim() !== "" && isMeant(line) ? DELETED : line)).join("\n"),
  };
  return { record: cleanedRecord, deleted: count.deleted };
}

export const forgetText = (record: ImportRecord): ImportRecord => ({ ...withoutText(record, () => true).record, textDeleted: true });

/** `canonicalOwner` maps a stored owner id to the one id its person has now, as in the registry: the two are compared. */
export function openImports(path: string, { canonicalOwner = (owner) => owner }: { readonly canonicalOwner?: (owner: string) => string } = {}): Imports {
  const shared = sharedRows<ImportRecord>(path, {
    read: () => new Map(readJsonFile(path, Stored, { rows: [] }).rows.map((r) => [r.id, { ...r, owner: canonicalOwner(r.owner) }])),
    content: (rows) => ({ rows: [...rows.values()] }),
    mode: 0o600,
  });
  // One that cannot be read stops the server here, and not at somebody's switch.
  shared.now();
  return {
    list: () => [...shared.now().values()],
    put(record) {
      const rows = shared.now();
      shared.write(rows, new Map([...rows, [record.id, record]]));
    },
    delete(id) {
      const rows = shared.now();
      if (rows.has(id)) shared.write(rows, new Map([...rows].filter(([other]) => other !== id)));
    },
    erase(said) {
      const wanted = said.trim().toLowerCase();
      if (wanted === "") return 0;
      const rows = shared.now();
      const cleaned = [...rows.values()].map((r) => withoutText(r, (text) => text.toLowerCase().includes(wanted))).filter((c) => c.deleted > 0);
      if (cleaned.length > 0) shared.write(rows, new Map([...rows, ...cleaned.map(({ record }) => [record.id, record] as const)]));
      return cleaned.reduce((n, c) => n + c.deleted, 0);
    },
  };
}
