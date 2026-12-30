"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowRight, ArrowUpRight, Check, Copy, Share } from "lucide-react";
import { Button } from "@open-deltat/examples/components/ui/button";
import { useCanShare } from "@/lib/use-locale";

/** What the calendar's page opens with right after it was made: the link to send, and what to do next. */
export function CalendarReady({ name, url, asksFirst, next }: { name: string; url: string; asksFirst: boolean; next: { readonly label: string; readonly href: string } }) {
  const canShare = useCanShare();
  const [copy, setCopy] = useState<"idle" | "copied" | "failed">("idle");

  const copyLink = async () => {
    setCopy(await navigator.clipboard.writeText(url).then(() => "copied" as const).catch(() => "failed" as const));
    setTimeout(() => setCopy("idle"), 2000);
  };

  return (
    <section aria-labelledby="ready" className="flex flex-col gap-4 rounded-3xl border border-dt-line bg-dt-surface p-5 shadow-dt-surface sm:p-6">
      <div>
        <h2 id="ready" className="flex items-center gap-2 text-lg font-semibold tracking-tight text-dt-ink">
          <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-dt-accent-soft text-dt-accent-ink">
            <Check aria-hidden className="size-4" />
          </span>
          {asksFirst ? "People can ask for a time now" : "People can book it now"}
        </h2>
        <p className="mt-3 rounded-xl bg-dt-sunken px-3.5 py-3 font-mono text-[13px] break-all text-dt-ink select-all">{url}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="lg" onClick={copyLink} className="h-11 rounded-full px-5 max-sm:grow">
          {copy === "copied" ? <Check /> : <Copy />}
          <span aria-live="polite">{copy === "copied" ? "Copied" : copy === "failed" ? "Select the link and copy it" : "Copy booking link"}</span>
        </Button>
        {canShare ? (
          // Closing the share sheet without sending rejects, and is not a failure.
          <Button type="button" size="lg" variant="outline" onClick={() => void navigator.share({ title: name, url }).catch(() => undefined)} className="h-11 rounded-full px-5">
            <Share /> Share
          </Button>
        ) : null}
        <Button asChild size="lg" variant="outline" className="h-11 rounded-full px-5 max-sm:grow">
          <a href={url} target="_blank" rel="noreferrer">
            Open booking page <ArrowUpRight />
          </a>
        </Button>
      </div>
      <div className="flex flex-wrap gap-x-6 border-t border-dt-line pt-2 text-sm font-medium text-dt-ink-2">
        <Link href={next.href} scroll={false} className="flex min-h-11 items-center gap-1.5 hover:text-dt-ink">
          {next.label} <ArrowRight aria-hidden className="size-4" />
        </Link>
        <Link href="/new" className="flex min-h-11 items-center hover:text-dt-ink">
          Create another
        </Link>
      </div>
    </section>
  );
}
