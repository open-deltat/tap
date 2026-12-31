"use client";

import { useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { ChevronRight, Loader2 } from "lucide-react";
import { openExample } from "@open-deltat/examples/actions/example";

/** The card on the dashboard that puts the made-up businesses into the account and goes to the first. */
export function OpenExample({ picture }: { picture: ReactNode }) {
  const router = useRouter();
  const [state, setState] = useState<{ readonly opening: boolean; readonly refused: string | null }>({ opening: false, refused: null });
  /** Set before the next render, so that a second press in the same moment does nothing. */
  const busy = useRef(false);

  const open = async () => {
    if (busy.current) return;
    busy.current = true;
    setState({ opening: true, refused: null });
    const result = await openExample(Intl.DateTimeFormat().resolvedOptions().timeZone).catch(
      () => ({ ok: false, error: "We could not reach the server. Try again." }) as const
    );
    // On success it stays busy: the next page is on its way.
    if (result.ok) return router.push(`/dashboard/c/${result.value.id}`);
    busy.current = false;
    setState({ opening: false, refused: result.error });
  };

  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        onClick={() => void open()}
        aria-busy={state.opening}
        className="flex items-center gap-4 rounded-3xl border border-dt-line bg-dt-surface p-4 text-left shadow-dt-surface outline-none transition-colors hover:border-dt-line-strong focus-visible:ring-[3px] focus-visible:ring-dt-ink/30 sm:gap-6 sm:p-5 sm:pr-6"
      >
        <span aria-hidden className="block w-24 shrink-0 rounded-2xl bg-dt-sunken p-2.5 text-dt-accent sm:w-44 sm:p-3">
          {picture}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-balance text-[1.25rem] font-semibold tracking-[-0.01em] text-dt-ink">Open two example businesses</span>
          <span aria-live="polite" className="mt-1 block text-[14.5px] leading-relaxed text-pretty text-dt-ink-2">
            {state.opening ? "Seating the guests" : "A restaurant and a practice with three doctors, full of bookings. Only you see them."}
          </span>
        </span>
        {state.opening ? (
          <Loader2 className="size-5 shrink-0 animate-spin text-dt-ink-3 motion-reduce:animate-none" />
        ) : (
          <ChevronRight className="size-5 shrink-0 text-dt-ink-3" />
        )}
      </button>
      {state.refused ? (
        <p role="alert" className="px-1 text-sm text-pretty text-dt-held-ink">
          {state.refused}
        </p>
      ) : null}
    </div>
  );
}
