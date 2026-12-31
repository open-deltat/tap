"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Check, Copy, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { makeClaimLink, withdrawClaimLink } from "@open-deltat/examples/actions/handover";
import { Button } from "@open-deltat/examples/components/ui/button";
import { Input } from "@open-deltat/examples/components/ui/input";
import { CLAIM_PAGE, claimLink } from "@open-deltat/examples/lib/claim-link";
import type { OfferView } from "@open-deltat/examples/lib/handover-service";

const NO_ANSWER = { ok: false, error: "We could not reach the server. Try again." } as const;
const BUTTON = "h-11 sm:h-9";

const dayIn = (timezone: string) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", timeZone: timezone });

/** A link that makes somebody else the owner of this calendar. */
export function GiveAway({ id, name, timezone, offer, isClosed }: { id: string; name: string; timezone: string; offer: OfferView; /** Nobody can book on it now. */ isClosed: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [made, setMade] = useState<{ code: string; until: number } | null>(null);
  const day = dayIn(timezone);
  const isOpen = offer.kind === "open";

  const make = () =>
    start(async () => {
      const link = await makeClaimLink(id).catch(() => NO_ANSWER);
      if (!link.ok) return void toast.error(link.error);
      setMade(link.value);
      start(() => router.refresh());
    });
  const withdraw = () =>
    start(async () => {
      const done = await withdrawClaimLink(id).catch(() => NO_ANSWER);
      if (!done.ok) return void toast.error(done.error);
      setMade(null);
      toast.success("The link does not work any more.");
      start(() => router.refresh());
    });

  return (
    <div className="flex max-w-xl flex-col gap-4">
      {offer.kind === "refused" ? (
        <p className="text-sm text-dt-held-ink">
          On {day.format(offer.at)}, whoever had the link said that this calendar is not theirs and asked for it to be removed. Its page is hidden. Delete the calendar below, or make a link for somebody else.
        </p>
      ) : offer.kind === "run out" ? (
        <p className="text-sm text-dt-ink-2">The link ran out on {day.format(offer.until)}. Nobody had used it.</p>
      ) : isOpen ? (
        <p className="text-sm text-dt-ink-2">
          {/* Never without its day: the link is dead after it. */}
          A link is open until {day.format(offer.until)}. Nobody has taken the calendar over yet.
        </p>
      ) : (
        <p className="text-sm text-dt-ink-2">
          Make a link and send it to the new owner of “{name}”. Once they take it over, the calendar and its bookings are theirs, and you can no longer open it. You cannot undo that.
        </p>
      )}
      {made && isOpen ? (
        <TheLink code={made.code} />
      ) : isOpen ? (
        <p className="text-sm text-dt-ink-3">We show a link only when it is made. If you lost it, make a new one, and the old one stops working.</p>
      ) : (
        <p className="text-sm text-dt-ink-3">
          {isClosed ? "Nobody can book on it until the new owner opens it." : "With bookings ahead, guests can go on booking. With none, the calendar closes until the new owner opens it."}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" className={BUTTON} disabled={pending} onClick={make}>
          {pending ? <Loader2 className="animate-spin motion-reduce:animate-none" /> : null}
          {isOpen || offer.kind === "run out" ? "Make a new link" : "Make a link"}
        </Button>
        {isOpen ? (
          <Button type="button" variant="ghost" className={BUTTON} disabled={pending} onClick={withdraw}>
            Withdraw the link
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/** Covered until somebody asks, because whoever reads it off a screen can take the calendar. */
function TheLink({ code }: { code: string }) {
  const [state, setState] = useState<"covered" | "copied" | "shown">("covered");
  const link = claimLink(window.location.origin, code);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setState("copied");
    } catch {
      // No access to the clipboard, so they copy it by hand.
      setState("shown");
    }
  };

  return (
    <div className="flex flex-col gap-3 rounded-2xl border border-dt-line bg-dt-surface p-4">
      <div className="flex flex-col gap-2 sm:flex-row">
        <Input
          readOnly
          aria-label="Link for the new owner"
          value={state === "shown" ? link : `${window.location.host}${CLAIM_PAGE}#••••••••••••`}
          onFocus={(e) => state === "shown" && e.currentTarget.select()}
          className="h-11 min-w-0 sm:h-9 sm:flex-1"
        />
        <Button type="button" className={BUTTON} onClick={copy}>
          {state === "copied" ? <Check /> : <Copy />}
          {state === "copied" ? "Copied" : "Copy the link"}
        </Button>
      </div>
      <p className="text-sm text-dt-ink-2">Whoever opens it can take the calendar, so send it only to the new owner. It works once, and you will not see it here again. If you make a new link, this one stops working.</p>
    </div>
  );
}
