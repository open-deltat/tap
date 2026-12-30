import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { DeltaT } from "@open-deltat/client";
import { z } from "zod";
import { calendarUid } from "./booking-details";
import { renderBooking } from "./ics";
import type { Mail, MailServer } from "./mail-server";
import { describeSpan } from "./meeting-request-service";
import { createRateLimiter } from "./rate-limit";

/**
 * Messages to the guest: booked, and cancelled by the owner.
 *
 * A message is written to the disk before the booking or the cancel is tried, and before it is sent
 * deltat is asked whether that really happened. So a crash at any point loses nothing and claims
 * nothing: after a restart the message is still here, and deltat knows the truth.
 *
 * What that guarantees, once the message is on the disk:
 * - It is sent at most twice. A copy is counted on the disk before it goes out. Only when the site or
 *   the connection dies while sending, nobody knows whether it arrived, and it is sent once more.
 * - It is lost only if that happens twice, or if the mail server takes no mail for two days.
 * - It is never sent for a booking that does not exist any more, or a cancel that did not happen.
 *
 * A row holds an address, so it goes as soon as it is sent. What stays for a day is an id without a
 * person, so that a step that is run again does not send again.
 */

const Row = z.object({
  id: z.string(),
  kind: z.enum(["booked", "cancelled"]),
  /** The opaque reference of the booking in deltat, which a group shares. */
  label: z.string(),
  calendarIds: z.array(z.string()).min(1),
  start: z.number(),
  end: z.number(),
  timezone: z.string(),
  /** What was booked, in the owner's words. */
  title: z.string(),
  to: z.string(),
  /** Booked with the guest's own account, so they can cancel it in "Your bookings". */
  hasAccount: z.boolean(),
  /** Cancelled, and what was paid by card goes back. */
  refunded: z.boolean(),
  createdAt: z.number(),
  notBefore: z.number(),
  /** How often the server has refused it. */
  refusals: z.number(),
  /** How many copies may have gone out. */
  copies: z.number(),
});
type Row = z.infer<typeof Row>;

export type GuestNote = Pick<Row, "kind" | "label" | "calendarIds" | "start" | "end" | "timezone" | "title" | "hasAccount" | "refunded"> & {
  readonly to: string | null;
};

/** What booking and cancelling need: say it before the step, and `done` after it, however it went. */
export interface GuestNotes {
  /** Whether messages go out at all here, so that a screen can say so. */
  readonly on: boolean;
  begin(note: GuestNote): { readonly willSend: boolean; done(): void };
}

export interface GuestMail extends GuestNotes {
  /** Send what is due. Runs one at a time; another call meanwhile makes it look once more. */
  run(): Promise<void>;
  /** Delete what waits for this address (a data-subject request). Returns how many. */
  erase(email: string): number;
}

/** For a site without a mail server. */
export const noGuestNotes = { on: false, begin: () => ({ willSend: false, done: () => {} }) } satisfies GuestNotes;

const DAY_MS = 86_400_000;
/** What has not happened this long after it was tried never will: every hold behind it has run out. */
const NEVER_HAPPENED_MS = 15 * 60_000;
const GIVE_UP_MS = 2 * DAY_MS;
/** After a mail server that could not be used, or that stopped answering. */
const SERVER_REST_MS = 60_000;
const MAX_COPIES = 2;
const MAX_ROWS = 10_000;
/** Anyone can type somebody else's address. */
const BOOKINGS_A_DAY_PER_ADDRESS = 10;
const waitAfter = (refusals: number) => Math.min(6 * 60, 4 ** refusals) * 60_000;

const Stored = z.object({ rows: z.array(Row), sent: z.array(z.object({ id: z.string(), at: z.number() })) });
type Stored = z.infer<typeof Stored>;

export function guestMessage(row: Omit<GuestNote, "to">, opts: { from: string; site: string | null; now: number }): Pick<Mail, "subject" | "text" | "calendarFile"> {
  const cancelled = row.kind === "cancelled";
  const what = [row.title, describeSpan(row.start, row.end, row.timezone)];
  const event = { uid: calendarUid({ id: row.label, label: row.label }), start: row.start, end: row.end, summary: row.title };
  const paragraphs = cancelled
    ? [
        "This booking was cancelled by the owner.",
        what.join("\n"),
        row.refunded && "What you paid goes back to your card.",
        "If it is in your calendar, opening the attached file takes it out. Some calendars cannot do that: then delete it there yourself.",
      ]
    : [
        "Your booking is confirmed.",
        what.join("\n"),
        "Open the attached file to put it in your calendar.",
        row.hasAccount && opts.site ? `To cancel it, go to ${opts.site}/dashboard/bookings` : "To change or cancel it, contact the owner directly.",
        "You did not book this? Then somebody typed your address by mistake, and you can ignore this message.",
      ];
  return {
    subject: `${cancelled ? "Cancelled" : "Booked"}: ${row.title}`,
    text: `${paragraphs.filter((p) => p !== false).join("\n\n")}\n`,
    calendarFile: { method: cancelled ? "CANCEL" : "PUBLISH", content: renderBooking(event, { cancelled, organizer: opts.from, now: opts.now }) },
  };
}

export function openGuestMail(
  path: string,
  deps: { readonly server: MailServer; readonly dt: Pick<DeltaT, "bookings">; readonly site: string | null; readonly now?: () => number }
): GuestMail {
  const { server, dt, site } = deps;
  const now = deps.now ?? Date.now;
  const load = (): Stored => {
    if (!existsSync(path)) return { rows: [], sent: [] };
    try {
      return Stored.parse(JSON.parse(readFileSync(path, "utf-8")));
    } catch {
      // Put aside, because a site that takes no bookings is worse than messages that wait for a person.
      renameSync(path, `${path}.unreadable`);
      console.error(`${path} could not be read. Its messages to guests are in ${path}.unreadable and were not sent.`);
      return { rows: [], sent: [] };
    }
  };
  const kept = load();
  const recipients = createRateLimiter({ limit: BOOKINGS_A_DAY_PER_ADDRESS, windowMs: DAY_MS, now });
  /** Steps running right now, whose outcome deltat cannot tell yet. */
  const underway = new Set<string>();
  const turn: { running: Promise<void> | null; again: boolean; serverRestsUntil: number } = { running: null, again: false, serverRestsUntil: 0 };

  // On the disk before anything relies on it, and by rename, so a crash leaves the old file or the new one.
  const write = (next: Stored): void => {
    mkdirSync(dirname(path), { recursive: true });
    const file = openSync(`${path}.tmp`, "w");
    try {
      writeFileSync(file, JSON.stringify(next));
      fsyncSync(file);
    } finally {
      closeSync(file);
    }
    renameSync(`${path}.tmp`, path);
    Object.assign(kept, next);
  };
  const save = (row: Row) => write({ ...kept, rows: kept.rows.map((r) => (r.id === row.id ? row : r)) });
  const drop = (id: string, sent: boolean) =>
    write({
      rows: kept.rows.filter((r) => r.id !== id),
      sent: [...kept.sent.filter((s) => s.at > now() - DAY_MS), ...(sent ? [{ id, at: now() }] : [])],
    });

  /** Whether what the message says is so. "unknown" until deltat can tell. */
  async function happened(row: Row): Promise<"yes" | "no" | "unknown"> {
    const found = await dt.bookings.getMany(row.calendarIds, { start: row.start, end: row.end }).catch(() => null);
    if (found === null) return "unknown";
    const standing = row.calendarIds.filter((id) => found[id]?.some((b) => b.label === row.label)).length;
    if (standing === (row.kind === "booked" ? row.calendarIds.length : 0)) return "yes";
    // A cancel that got through only half is finished by whoever tries again.
    const untouched = standing === (row.kind === "booked" ? 0 : row.calendarIds.length);
    return untouched && now() - row.createdAt > NEVER_HAPPENED_MS ? "no" : "unknown";
  }

  /** False when the mail server cannot be used, and the rest can wait too. */
  async function handle(row: Row): Promise<boolean> {
    if (now() >= row.end || now() - row.createdAt > GIVE_UP_MS || row.copies >= MAX_COPIES) {
      console.warn(`A message to a guest (${row.kind}) was given up${row.copies > 0 ? ", but may have arrived" : ""}.`);
      drop(row.id, false);
      return true;
    }
    const so = await happened(row);
    if (so === "no") drop(row.id, false);
    if (so !== "yes") return true;

    save({ ...row, copies: row.copies + 1 });
    const outcome = await server.send({
      ...guestMessage(row, { from: server.from, site, now: row.createdAt }),
      to: row.to,
      messageId: `<${row.kind}.${row.label}@${server.from.slice(server.from.lastIndexOf("@") + 1)}>`,
    });
    // Erased while it was being sent.
    if (!kept.rows.some((r) => r.id === row.id)) return true;
    if (outcome === "sent") drop(row.id, true);
    if (outcome === "refused") save({ ...row, refusals: row.refusals + 1, notBefore: now() + waitAfter(row.refusals) });
    if (outcome === "unclear") save({ ...row, copies: row.copies + 1, notBefore: now() + SERVER_REST_MS });
    if (outcome === "unreachable") save(row);
    return outcome !== "unreachable";
  }

  async function pass(): Promise<void> {
    if (now() < turn.serverRestsUntil) return;
    for (const row of kept.rows.filter((r) => !underway.has(r.id) && r.notBefore <= now())) {
      if (await handle(row)) continue;
      turn.serverRestsUntil = now() + SERVER_REST_MS;
      return;
    }
  }

  const run = (): Promise<void> => {
    if (turn.running) {
      turn.again = true;
      return turn.running;
    }
    turn.running = (async () => {
      try {
        do {
          turn.again = false;
          await pass();
        } while (turn.again);
      } finally {
        turn.running = null;
      }
    })();
    return turn.running;
  };

  return {
    on: true,
    begin({ to, ...note }) {
      const id = `${note.kind}:${note.label}`;
      const known = kept.rows.some((r) => r.id === id) || kept.sent.some((s) => s.id === id);
      if (!known) {
        if (to === null || kept.rows.length >= MAX_ROWS) return noGuestNotes.begin();
        if (note.kind === "booked" && !recipients.check(to.toLowerCase()).allowed) return noGuestNotes.begin();
        try {
          write({ ...kept, rows: [...kept.rows, { ...note, id, to, createdAt: now(), notBefore: 0, refusals: 0, copies: 0 }] });
        } catch (err) {
          // A full disk must not stop anyone from booking or cancelling.
          console.error(`A message to a guest could not be written down: ${String(err)}`);
          return noGuestNotes.begin();
        }
      }
      underway.add(id);
      return {
        willSend: true,
        done: () => {
          underway.delete(id);
          void run().catch((err: unknown) => console.error(`Messages to guests could not be sent: ${String(err)}`));
        },
      };
    },
    run,
    erase(email) {
      const theirs = kept.rows.filter((r) => r.to.toLowerCase() === email.trim().toLowerCase());
      if (theirs.length > 0) write({ ...kept, rows: kept.rows.filter((r) => !theirs.includes(r)) });
      return theirs.length;
    },
  };
}
