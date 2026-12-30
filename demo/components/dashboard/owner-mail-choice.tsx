"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { chooseOwnerMail } from "@open-deltat/examples/actions/my-bookables";
import { Segmented } from "@open-deltat/examples/components/ui/segmented";
import type { OwnerMail, OwnerSetting } from "@open-deltat/examples/lib/guest-mail";

// How the owner hears that a guest booked or cancelled, for all their calendars. The address is the
// one they sign in with, so there is nothing to type.

const CHOICES: { value: OwnerMail; label: string }[] = [
  { value: "each", label: "Every booking" },
  { value: "daily", label: "Once a day" },
  { value: "never", label: "Never" },
];

const SAYS: Record<OwnerMail, (to: string) => string> = {
  each: (to) => `${to} gets an email each time a guest books or cancels.`,
  daily: (to) => `${to} gets one email at 7:00 in the morning, with what guests booked and cancelled.`,
  never: () => "No emails. New bookings are on the page of each calendar.",
};

/** `initial` is null where this site sends no email. */
export function OwnerMailChoice({ initial }: { initial: OwnerSetting | null }) {
  const [when, setWhen] = useState(initial?.when ?? "never");
  const [pending, start] = useTransition();

  /** Shown at once, and put back if the server could not do it. */
  const choose = (next: OwnerMail) => {
    const before = when;
    setWhen(next);
    start(async () => {
      const saved = await chooseOwnerMail(next).catch(() => ({ ok: false, error: "We could not reach the server. Try again." }) as const);
      if (saved.ok) return;
      setWhen(before);
      toast.error(saved.error);
    });
  };

  return (
    <section className="flex flex-col gap-3" aria-labelledby="owner-mail">
      <h2 id="owner-mail" className="text-[15px] font-semibold text-dt-ink">
        Email me about bookings
      </h2>
      {initial === null ? (
        <p className="max-w-prose text-pretty text-[15px] text-dt-ink-2">This site sends no email. New bookings are on the page of each calendar.</p>
      ) : initial.email === null ? (
        <p className="max-w-prose text-pretty text-[15px] text-dt-ink-2">
          We have no confirmed email address of yours yet.{" "}
          <a href="/auth/login?returnTo=/dashboard" className="inline-block py-2.5 font-medium text-dt-ink underline underline-offset-4 sm:py-0">
            Sign in again
          </a>{" "}
          to pass it on.
        </p>
      ) : (
        <>
          <Segmented
            ariaLabel="Email me about bookings"
            className="justify-start [&_button]:h-11 sm:[&_button]:h-9"
            items={CHOICES.map((c) => ({ ...c, disabled: pending }))}
            value={when}
            onChange={choose}
          />
          <p className="max-w-prose text-pretty text-[15px] text-dt-ink-2 [overflow-wrap:anywhere]" aria-live="polite">
            {SAYS[when](initial.email)}
            {initial.confirmed || when === "never" ? null : " It is the address you sign in with. This site has not checked that it reaches you."}
          </p>
        </>
      )}
    </section>
  );
}
