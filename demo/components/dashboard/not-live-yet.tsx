"use client";

import { useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { openForBookings } from "@open-deltat/examples/actions/handover";
import type { OfferView } from "@open-deltat/examples/lib/handover-service";
import { MainButton, Refusal } from "@/components/import/controls";

/** On top of a calendar that was made for somebody: what its owner does next. */
export function NotLiveYet({ id, offer, deleteIt }: { id: string; offer: OfferView; /** The button for it, shown once somebody asked for that. */ deleteIt: ReactNode }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const open = () =>
    start(async () => {
      const opened = await openForBookings(id).catch(() => ({ ok: false, error: "We could not reach the server. Try again." }) as const);
      setError(opened.ok ? null : opened.error);
      if (!opened.ok) return;
      toast.success("Open. People can book now.");
      start(() => router.refresh());
    });

  const { title, text } = SAYS[offer.kind];
  return (
    <section className="flex flex-col gap-4 rounded-3xl border border-dt-line bg-dt-surface px-5 py-5 shadow-dt-surface sm:flex-row sm:items-center sm:justify-between sm:px-6">
      <div className="flex min-w-0 flex-col gap-1">
        <h2 className="text-lg font-semibold tracking-tight text-balance text-dt-ink">{title}</h2>
        <p className="max-w-prose text-[15px] leading-relaxed text-dt-ink-2">{text}</p>
        {error ? <Refusal>{error}</Refusal> : null}
      </div>
      {offer.kind === "refused" ? (
        deleteIt
      ) : offer.kind === "open" ? null : (
        <MainButton busy={pending} onClick={open} className="shrink-0">
          Open for bookings
        </MainButton>
      )}
    </section>
  );
}

const SAYS: Record<OfferView["kind"], { title: string; text: string }> = {
  taken: { title: "This calendar is yours now", text: "Nobody can book yet. Check the hours below and save what you change, then open it." },
  none: { title: "Nobody can book here yet", text: "This calendar is closed. Check the hours, then open it." },
  "run out": { title: "Nobody can book here yet", text: "The link to take it over has run out. Make a new one under Settings, or open the calendar yourself." },
  open: { title: "Waiting for its new owner", text: "Nobody can book until they have taken it over and opened it. You can replace or withdraw the link under Settings." },
  refused: { title: "They asked for this page to be removed", text: "Whoever had the link said it isn’t theirs, so the page is hidden. Delete the calendar, or make a link for somebody else under Settings." },
};
