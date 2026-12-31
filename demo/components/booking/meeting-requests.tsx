"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Loader2, LogIn, Send } from "lucide-react";
import { Button } from "@open-deltat/examples/components/ui/button";
import {
  myMeetingRequests,
  requestMeeting,
  withdrawMeetingRequest,
  type RequestView,
} from "@open-deltat/examples/actions/meeting-requests";
import type { RequestContact } from "@open-deltat/examples/lib/meeting-requests";
import { cancelInWords, type CancelRule } from "@open-deltat/examples/lib/booking-rules";
import { Field, TextArea } from "@/components/form-fields";
import { EmailField, NameField, QuestionFields } from "./guest-fields";
import { fieldId, type GuestForm } from "./guest-form";
import { RequestStatus, spanLabel } from "./request-status";
import type { Slot } from "./slots";

// Asking the owner for a time they approve themselves, and what became of it. Asking holds nothing:
// the owner answers later, and the answer is listed under the calendar.

export type MeetingRequests = ReturnType<typeof useMeetingRequests>;

export function useMeetingRequests({ calendarId, form, initial }: { calendarId: string; form: GuestForm; initial: readonly RequestView[] }) {
  const [list, setList] = useState(initial);
  const [note, setNote] = useState("");
  const [pending, start] = useTransition();
  const refresh = async () => setList(await myMeetingRequests(calendarId));

  const send = (slot: Slot, onSent: () => void) => {
    const filled = form.check();
    if (!filled) return;
    start(async () => {
      const result = await requestMeeting({ calendarId, start: slot.start, end: slot.end, note, ...filled });
      if (!result.ok) {
        form.refused(result);
        if (!result.fields) toast.error(result.error === "SIGN_IN_REQUIRED" ? "Sign in to send a request." : result.error);
        return;
      }
      toast.success("Request sent. You will see the answer here.");
      setNote("");
      form.reset();
      onSent();
      await refresh();
    });
  };

  const withdraw = (id: string) =>
    start(async () => {
      const result = await withdrawMeetingRequest(id);
      if (!result.ok) toast.error(result.error);
      await refresh();
    });

  return { list, note, setNote, pending, send, withdraw };
}

export function RequestForm({
  requests: { note, setNote, pending, send },
  form,
  slot,
  when,
  contact,
  cancel,
  signInHref,
  onClose,
}: {
  requests: MeetingRequests;
  form: GuestForm;
  slot: Slot;
  when: string;
  /** Who they are signed in as, which the owner sees. */
  contact: RequestContact | null;
  cancel: CancelRule;
  /** Null when the visitor is signed in, or sign-in is not configured here. */
  signInHref: string | null;
  onClose: () => void;
}) {
  const { errors } = form;
  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (!pending) send(slot, onClose);
      }}
      className="contents"
    >
      <div className="flex flex-col items-center gap-1 text-center">
        <p className="text-sm text-dt-ink-2">Ask for</p>
        <p className="text-lg font-semibold">{when}</p>
        <p className="text-sm text-pretty text-dt-ink-2">The owner confirms this one. Nothing is reserved until they say yes.</p>
      </div>
      {signInHref ? (
        <div className="flex justify-center gap-2">
          <Button asChild className="h-11 sm:h-9">
            <a href={signInHref}>
              <LogIn /> Sign in to ask
            </a>
          </Button>
          <Button type="button" variant="ghost" className="h-11 sm:h-9" onClick={onClose}>
            Back
          </Button>
        </div>
      ) : (
        <>
          {contact ? (
            <p className="text-center text-sm text-dt-ink-2 [overflow-wrap:anywhere]">
              Asking as {contact.name}
              {contact.email && form.asked.email !== "none" ? ` (${contact.email})` : ""}
            </p>
          ) : null}
          {contact === null || errors.name ? <NameField form={form} /> : null}
          {!contact?.email || errors.email ? <EmailField form={form} label="Email" placeholder="Only the owner sees it" /> : null}
          <QuestionFields form={form} />
          <Field id={fieldId("note")} label="What is it about? (optional)" error={undefined}>
            {(described) => <TextArea {...described} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} rows={3} />}
          </Field>
          <div className="flex gap-2">
            <Button type="submit" disabled={pending} className="h-11 flex-1 sm:h-9">
              {pending ? <Loader2 className="animate-spin motion-reduce:animate-none" /> : <Send />}
              Send request
            </Button>
            <Button type="button" variant="ghost" onClick={onClose} disabled={pending} className="h-11 sm:h-9">
              Back
            </Button>
          </div>
          {cancel.kind === "always" ? null : <p className="text-center text-sm text-pretty text-dt-ink-2">Once it is booked: {cancelInWords(cancel)}</p>}
        </>
      )}
    </form>
  );
}

export function MyRequests({ requests: { list, pending, withdraw }, timezone, locale }: { requests: MeetingRequests; timezone: string; locale: string }) {
  if (list.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      <h2 className="text-sm font-medium">Your requests</h2>
      <ul className="flex flex-col divide-y rounded-lg border">
        {list.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
            <div className="flex min-w-0 flex-col [overflow-wrap:anywhere]">
              <span>{spanLabel(r.start, r.end, timezone, locale)}</span>
              {r.reason ? <span className="text-muted-foreground text-xs">“{r.reason}”</span> : null}
            </div>
            <div className="flex items-center gap-2">
              <RequestStatus status={r.status} />
              {r.status === "pending" ? (
                <Button variant="ghost" size="sm" className="h-11 sm:h-8" onClick={() => withdraw(r.id)} disabled={pending}>
                  Withdraw
                </Button>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
