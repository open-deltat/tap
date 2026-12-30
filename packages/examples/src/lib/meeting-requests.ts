import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { StoredAnswers, type Answer } from "./booking-questions";
import { StoredCancelRule, type CancelRule } from "./booking-rules";

// Meeting requests: someone signed in asks for a time on a calendar whose owner confirms each
// meeting. A request is deliberately NOT a deltat hold. A hold is sized to a conversation (minutes,
// PRINCIPLES.md: "anything longer is squatting") and deltat caps it at an hour, while an owner may
// answer tomorrow. So the request lives here, beside the registry, and the time is only taken when
// the owner approves (hold and commit in one step, refused if someone else got there first).
//
// Who asked is recorded as the verified principal (`iss#sub`), never as an email (NOT-02 keeps
// identity out of the kernel). The contact the owner sees comes from the identity provider's
// userinfo for that same subject, so "verified" means the provider said so, not the requester.
// One file, one process, the same honest limit as the registry beside it.

/** Ceiling on stored requests, so a caller who outlasts the rate limits still cannot fill the disk. */
export const MAX_MEETING_REQUESTS = 20_000;

export interface RequestContact {
  readonly name: string;
  /** From the identity provider's userinfo; null when it gave none. */
  readonly email: string | null;
  /** True only when the provider marked the email verified. */
  readonly emailVerified: boolean;
}

export type RequestDecision =
  | { readonly status: "pending" }
  | { readonly status: "approved"; readonly decidedAt: number; readonly bookingId: string }
  /** It was approved and booked, and one of the two cancelled the booking afterwards. */
  | { readonly status: "cancelled"; readonly decidedAt: number }
  | { readonly status: "declined"; readonly decidedAt: number; readonly reason: string | null }
  /** The owner approved, but the time had been taken meanwhile; nothing was booked. */
  | { readonly status: "unavailable"; readonly decidedAt: number }
  | { readonly status: "withdrawn"; readonly decidedAt: number }
  /**
   * The owner approved, the commit's reply was lost, and nothing could confirm whether it booked.
   * Final, like every decision: approving it again could book the same request twice, so the owner
   * checks their calendar instead. The safe direction (INV-01): a request stuck, never two bookings.
   */
  | { readonly status: "unconfirmed"; readonly decidedAt: number };

export type RequestStatus = RequestDecision["status"];

export interface MeetingRequest {
  readonly id: string;
  readonly calendarId: string;
  /** The verified principal who asked (`iss#sub`). Authorization for "my requests" and withdrawal. */
  readonly requester: string;
  readonly contact: RequestContact;
  readonly start: number;
  readonly end: number;
  readonly note: string | null;
  /** What they answered to the owner's questions. Kept until the owner has answered: then they are with the booking, or of no use. */
  readonly answers?: readonly Answer[];
  /** Until when the booking could be cancelled, as it was shown when they asked. Absent is until it starts. */
  readonly cancel?: CancelRule;
  readonly createdAt: number;
  readonly decision: RequestDecision;
}

/** The stored decision, except that a request still pending when its time has come is expired. */
export function effectiveStatus(request: MeetingRequest, now: number): RequestStatus | "expired" {
  return request.decision.status === "pending" && request.start <= now ? "expired" : request.decision.status;
}

/** What this person asked for and has no answer to yet, on any calendar. */
export const waitingRequests = (store: Pick<MeetingRequestStore, "listForRequester">, requester: string, now: number): MeetingRequest[] =>
  store.listForRequester(requester).filter((r) => effectiveStatus(r, now) === "pending");

export interface NewMeetingRequest {
  calendarId: string;
  requester: string;
  contact: RequestContact;
  start: number;
  end: number;
  note: string | null;
  answers?: readonly Answer[];
  cancel?: CancelRule;
}

export interface MeetingRequestStore {
  create(input: NewMeetingRequest): MeetingRequest;
  get(id: string): MeetingRequest | undefined;
  /** Every request on a calendar, newest first. */
  listForCalendar(calendarId: string): MeetingRequest[];
  /** Every request a principal made, newest first. */
  listForRequester(requester: string): MeetingRequest[];
  /** What the person tells the owner now, for a request that is still pending: it replaces all they told before. */
  retell(id: string, told: Pick<MeetingRequest, "contact" | "note" | "answers" | "cancel">): MeetingRequest | undefined;
  /**
   * Record a decision on a request that is still pending. Returns the updated request, or undefined
   * when there is no such request or it was already decided: a decision is made once.
   */
  decide(id: string, decision: Exclude<RequestDecision, { status: "pending" | "cancelled" }>): MeetingRequest | undefined;
  /** Mark the approved request behind a booking as cancelled. Does nothing when no request is behind it. */
  bookingCancelled(bookingId: string): void;
  /** Delete every request with this email (case-insensitive), whatever became of it. Returns how many. */
  erase(email: string): number;
  count(): number;
}

interface StoreFile {
  readonly version: 1;
  readonly requests: readonly MeetingRequest[];
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function isDecision(value: unknown): value is RequestDecision {
  if (!isRecord(value)) return false;
  switch (value.status) {
    case "pending":
      return true;
    case "approved":
      return isNumber(value.decidedAt) && typeof value.bookingId === "string";
    case "declined":
      return isNumber(value.decidedAt) && (value.reason === null || typeof value.reason === "string");
    case "cancelled":
    case "unavailable":
    case "withdrawn":
    case "unconfirmed":
      return isNumber(value.decidedAt);
    default:
      return false;
  }
}

function isMeetingRequest(value: unknown): value is MeetingRequest {
  if (!isRecord(value) || !isRecord(value.contact)) return false;
  const c = value.contact;
  return (
    typeof value.id === "string" &&
    typeof value.calendarId === "string" &&
    typeof value.requester === "string" &&
    typeof c.name === "string" &&
    (c.email === null || typeof c.email === "string") &&
    typeof c.emailVerified === "boolean" &&
    isNumber(value.start) &&
    isNumber(value.end) &&
    value.end > value.start &&
    (value.note === null || typeof value.note === "string") &&
    isNumber(value.createdAt) &&
    isDecision(value.decision)
  );
}

function load(path: string, canonicalRequester: (id: string) => string): Map<string, MeetingRequest> {
  try {
    if (!existsSync(path)) return new Map();
    const parsed: unknown = JSON.parse(readFileSync(path, "utf-8"));
    const requests = isRecord(parsed) ? parsed.requests : undefined;
    if (!Array.isArray(requests)) return new Map();
    // A request that fails its shape check is dropped rather than trusted, as in the registry. Its
    // requester is read as the one id that person has now, as the registry reads owners.
    return new Map(
      requests
        .filter(isMeetingRequest)
        .map((r) => [r.id, { ...r, requester: canonicalRequester(r.requester), answers: StoredAnswers.parse(r.answers), cancel: StoredCancelRule.safeParse(r.cancel).data }])
    );
  } catch {
    return new Map();
  }
}

const newestFirst = (a: MeetingRequest, b: MeetingRequest) => b.createdAt - a.createdAt;

export function openMeetingRequestStore(
  path: string,
  opts?: {
    maxEntries?: number;
    now?: () => number;
    newId?: () => string;
    /** Maps a stored requester id to the one id its person has now (auth-config.ts canonicalPrincipalId). */
    canonicalRequester?: (id: string) => string;
  }
): MeetingRequestStore {
  const maxEntries = opts?.maxEntries ?? MAX_MEETING_REQUESTS;
  const now = opts?.now ?? Date.now;
  const newId = opts?.newId ?? (() => crypto.randomUUID());
  const requests = load(path, opts?.canonicalRequester ?? ((id) => id));

  // Sibling then rename, so a crash mid-write cannot truncate every request at once.
  const flush = (): void => {
    const dir = dirname(path);
    if (dir && !existsSync(dir)) mkdirSync(dir, { recursive: true });
    const tmp = `${path}.tmp`;
    const file: StoreFile = { version: 1, requests: [...requests.values()] };
    writeFileSync(tmp, JSON.stringify(file));
    renameSync(tmp, path);
  };

  return {
    create(input) {
      if (requests.size >= maxEntries) {
        throw new Error("Too many meeting requests are stored right now; none can be added.");
      }
      const request: MeetingRequest = {
        id: newId(),
        ...input,
        createdAt: now(),
        decision: { status: "pending" },
      };
      requests.set(request.id, request);
      flush();
      return request;
    },

    get(id) {
      return requests.get(id);
    },

    listForCalendar(calendarId) {
      return [...requests.values()].filter((r) => r.calendarId === calendarId).sort(newestFirst);
    },

    listForRequester(requester) {
      return [...requests.values()].filter((r) => r.requester === requester).sort(newestFirst);
    },

    retell(id, told) {
      const request = requests.get(id);
      if (!request || request.decision.status !== "pending") return undefined;
      const retold: MeetingRequest = { ...request, ...told };
      requests.set(id, retold);
      flush();
      return retold;
    },

    decide(id, decision) {
      const request = requests.get(id);
      if (!request || request.decision.status !== "pending") return undefined;
      // An unconfirmed one may have booked without a row that says whose it is, so the owner needs them.
      const answers = decision.status === "unconfirmed" ? request.answers : [];
      const decided: MeetingRequest = { ...request, answers, decision };
      requests.set(id, decided);
      flush();
      return decided;
    },

    bookingCancelled(bookingId) {
      const request = [...requests.values()].find(
        (r) => r.decision.status === "approved" && r.decision.bookingId === bookingId
      );
      if (!request) return;
      requests.set(request.id, { ...request, decision: { status: "cancelled", decidedAt: now() } });
      flush();
    },

    erase(email) {
      const theirs = [...requests.values()].filter((r) => r.contact.email?.trim().toLowerCase() === email.trim().toLowerCase());
      theirs.forEach((r) => requests.delete(r.id));
      if (theirs.length > 0) flush();
      return theirs.length;
    },

    count() {
      return requests.size;
    },
  };
}
