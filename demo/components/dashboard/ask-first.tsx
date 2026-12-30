"use client";

import { useState, useTransition } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@open-deltat/examples/components/ui/button";

/** A button for something that cannot be undone. It asks once more in its own place. */
export function AskFirst({
  label,
  question,
  yes,
  run,
}: {
  label: string;
  /** What will happen, before they say yes. */
  question: string;
  yes: string;
  /** Does it. A refusal's reason stays beside the button. */
  run: () => Promise<{ ok: true } | { ok: false; error: string }>;
}) {
  const [asking, setAsking] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const confirmed = () =>
    start(async () => {
      const result = await run().catch(() => ({ ok: false, error: "No answer, so it may not have worked. Look again, then try once more." }) as const);
      setRefused(result.ok ? null : result.error);
      setAsking(false);
    });
  if (!asking) {
    return (
      <div className="flex flex-col gap-2">
        <Button variant="outline" size="sm" className="self-start max-sm:h-11" onClick={() => setAsking(true)}>
          {label}
        </Button>
        {refused ? (
          <p role="alert" className="max-w-prose text-pretty text-sm text-dt-held-ink">
            {refused}
          </p>
        ) : null}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <p className="max-w-prose text-pretty text-sm text-dt-ink [overflow-wrap:anywhere]">{question}</p>
      <div className="flex gap-2">
        <Button variant="destructive" size="sm" className="max-sm:h-11" disabled={pending} onClick={confirmed}>
          {pending ? <Loader2 className="animate-spin motion-reduce:animate-none" /> : null}
          {yes}
        </Button>
        {/* Focus lands on the harmless answer, so a second Enter changes nothing. */}
        <Button variant="ghost" size="sm" className="max-sm:h-11" disabled={pending} onClick={() => setAsking(false)} autoFocus>
          Keep it
        </Button>
      </div>
    </div>
  );
}
