import { ExternalLink } from "lucide-react";
import type { LinkState } from "@open-deltat/examples/lib/name-link";

/** The owner's own address at delt.at, and whether anybody can book there right now. */
export function OwnName({ state }: { state: LinkState }) {
  return (
    <section className="rounded-3xl border border-dt-line bg-dt-surface px-5 py-5 shadow-dt-surface sm:px-6">
      {state.kind === "open" ? (
        <a href={state.address} target="_blank" rel="noreferrer" className="flex min-h-11 items-center gap-3 outline-none focus-visible:underline">
          <span className="min-w-0 flex-1">
            <span className="block text-sm text-dt-ink-2">People book at</span>
            <span className="block text-lg font-semibold tracking-tight text-dt-ink [overflow-wrap:anywhere]">{state.address.split("://")[1]}</span>
          </span>
          <ExternalLink aria-hidden className="size-4 shrink-0 text-dt-ink-3" />
        </a>
      ) : (
        <>
          <h2 className="text-lg font-semibold tracking-tight text-balance text-dt-ink">Nobody can book at your delt.at address right now</h2>
          <p className="mt-1 text-[15px] text-pretty text-dt-ink-2">
            {state.kind === "refused" ? state.why : "This site is not connected to delt.at. It keeps trying by itself."} The bookings you have are not affected.
          </p>
        </>
      )}
      <p className="mt-3 text-[13px] text-pretty text-dt-ink-3">
        To change the name, run <code className="font-mono text-dt-ink-2">./name.sh new-name</code> on your server. Links with the old one stop working.
      </p>
    </section>
  );
}
