import { StoredAnswers, type Answer } from "./booking-questions";
import { StoredCancelRule, type CancelRule } from "./booking-rules";
import { listFile } from "./move-files";
import { sharedRows } from "./shared-rows";

// Meeting requests: someone signed in asks for a time on a calendar whose owner confirms each
// meeting. A request is deliberately NOT a deltat hold. A hold is sized to a conversation (minutes,
// PRINCIPLES.md: "anything longer is squatting") and deltat caps it at an hour, while an owner may
// answer tomorrow. So the request lives here, beside the registry, and the time is only taken when
// the owner approves (hold and commit in one step, refused if someone else got there first).
//
// Who asked is recorded as the verified principal (`iss#sub`), never as an email (NOT-02 keeps
// identity out of the kernel). The contact the owner sees comes from the identity provider's
// userinfo for that same subject, so "verified" means the provider said so, not the requester.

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
  /** Remove every request on a calendar, whatever became of it. */
  forgetCalendar(calendarId: string): void;
  /** The accounts that asked with this email, for whoever runs the site (demo/scripts/blocks.ts). */
  accountsWith(email: string): string[];
  /** Delete every request with this email (case-insensitive), whatever became of it. Returns how many. */
  erase(email: string): number;
  count(): number;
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

export const meetingRequestsFile = listFile("requests", "id");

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
  const canonicalRequester = opts?.canonicalRequester ?? ((id) => id);
  // A request that fails its shape check is dropped rather than trusted, as in the registry. Its
  // requester is read as the one id that person has now, as the registry reads owners.
  const shared = sharedRows<MeetingRequest>(
    path,
    meetingRequestsFile,
    (rows) =>
      new Map(
        rows
          .map(([, row]) => row)
          .filter(isMeetingRequest)
          .map((r) => [r.id, { ...r, requester: canonicalRequester(r.requester), answers: StoredAnswers.parse(r.answers), cancel: StoredCancelRule.safeParse(r.cancel).data }])
      )
  );
  const all = () => [...shared.now().values()];
  const withEmail = (email: string) => all().filter((r) => r.contact.email?.trim().toLowerCase() === email.trim().toLowerCase());
  const save = (request: MeetingRequest): MeetingRequest => {
    shared.change([[request.id, request]]);
    return request;
  };

  return {
    create(input) {
      if (shared.now().size >= maxEntries) {
        throw new Error("Too many meeting requests are stored right now; none can be added.");
      }
      return save({
        id: newId(),
        ...input,
        createdAt: now(),
        decision: { status: "pending" },
      });
    },

    get(id) {
      return shared.now().get(id);
    },

    listForCalendar(calendarId) {
      return all().filter((r) => r.calendarId === calendarId).sort(newestFirst);
    },

    listForRequester(requester) {
      return all().filter((r) => r.requester === requester).sort(newestFirst);
    },

    retell(id, told) {
      const request = shared.now().get(id);
      return request?.decision.status === "pending" ? save({ ...request, ...told }) : undefined;
    },

    decide(id, decision) {
      const request = shared.now().get(id);
      if (request?.decision.status !== "pending") return undefined;
      // An unconfirmed one may have booked without a row that says whose it is, so the owner needs them.
      const answers = decision.status === "unconfirmed" ? request.answers : [];
      return save({ ...request, answers, decision });
    },

    bookingCancelled(bookingId) {
      const request = all().find((r) => r.decision.status === "approved" && r.decision.bookingId === bookingId);
      if (request) save({ ...request, decision: { status: "cancelled", decidedAt: now() } });
    },

    forgetCalendar(calendarId) {
      shared.change([], all().filter((r) => r.calendarId === calendarId).map((r) => r.id));
    },

    accountsWith: (email) => withEmail(email).map((r) => r.requester),

    erase(email) {
      const theirs = withEmail(email);
      shared.change([], theirs.map((r) => r.id));
      return theirs.length;
    },

    count() {
      return shared.now().size;
    },
  };
}
