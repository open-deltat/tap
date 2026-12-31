"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ExternalLink, Loader2 } from "lucide-react";
import { takeName } from "@open-deltat/examples/actions/my-bookables";
import { Button } from "@open-deltat/examples/components/ui/button";
import { Input } from "@open-deltat/examples/components/ui/input";
import { Label } from "@open-deltat/examples/components/ui/label";
import type { MyName } from "@open-deltat/examples/lib/account-names";
import { NAME_IS_LENT, nameProblem } from "@open-deltat/examples/lib/name-rules";

/** The short name of the signed-in owner: the address people open, and taking or changing it. */
export function AccountName({ mine, before, after }: { mine: MyName | null; /** What stands before and after the name in an address. */ before: string; after: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const take = () => {
    const wrong = nameProblem(name);
    setProblem(wrong);
    if (wrong !== null) return;
    start(async () => {
      const taken = await takeName(name).catch(() => ({ ok: false, error: "We could not reach the server. Try again." }) as const);
      if (!taken.ok) return setProblem(taken.error);
      setOpen(false);
      setName("");
      start(() => router.refresh());
    });
  };

  return (
    <section className="flex flex-col gap-4 rounded-3xl border border-dt-line bg-dt-surface px-5 py-5 shadow-dt-surface sm:px-6">
      {mine === null ? (
        <div>
          <h2 className="text-lg font-semibold tracking-tight text-balance text-dt-ink">One address for your calendars</h2>
          <p className="mt-1 text-[15px] text-pretty text-dt-ink-2">
            A short name that people can remember. Its page shows the calendars you have in search, and any other you choose in its settings.
          </p>
        </div>
      ) : mine.offline ? (
        <div>
          <h2 className="text-lg font-semibold tracking-tight text-balance text-dt-ink [overflow-wrap:anywhere]">Nobody can open {mine.name} any more</h2>
          <p className="mt-1 text-[15px] text-pretty text-dt-ink-2">{mine.offline} Your calendars, their links and your bookings are not affected.</p>
        </div>
      ) : (
        <a href={mine.address} target="_blank" rel="noreferrer" className="flex min-h-11 items-center gap-3 outline-none focus-visible:underline">
          <span className="min-w-0 flex-1">
            <span className="block text-sm text-dt-ink-2">People find your calendars at</span>
            <span className="block text-lg font-semibold tracking-tight text-dt-ink [overflow-wrap:anywhere]">{mine.address.split("://")[1]}</span>
          </span>
          <ExternalLink aria-hidden className="size-4 shrink-0 text-dt-ink-3" />
        </a>
      )}
      {open ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            take();
          }}
          className="flex flex-col gap-3"
        >
          <Label htmlFor="short-name">{mine ? "New name" : "Name"}</Label>
          <Input
            id="short-name"
            value={name}
            onChange={(e) => {
              setName(e.target.value.toLowerCase());
              setProblem(null);
            }}
            maxLength={30}
            autoFocus
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            aria-invalid={problem !== null}
            aria-describedby="short-name-says"
            className="h-11 sm:h-9"
          />
          <p id="short-name-says" role={problem ? "alert" : undefined} className="text-sm text-pretty text-dt-ink-2 [overflow-wrap:anywhere]">
            {problem ?? `${before}${name || "your-name"}${after}`}
          </p>
          {mine ? (
            <p className="text-sm text-pretty text-dt-ink-2">
              {mine.name} stops working at once, and links with it lead nowhere. Nobody else gets it for 90 days, and in that time you can take it back. Bookings stay as they are.
            </p>
          ) : null}
          <p className="text-sm text-pretty text-dt-ink-2">{NAME_IS_LENT}</p>
          <div className="flex gap-2">
            <Button type="submit" disabled={pending} className="h-11 sm:h-9">
              {pending ? <Loader2 className="animate-spin motion-reduce:animate-none" /> : null}
              {mine ? "Change the name" : "Take this name"}
            </Button>
            <Button type="button" variant="ghost" disabled={pending} onClick={() => setOpen(false)} className="h-11 sm:h-9">
              {mine ? `Keep ${mine.name}` : "Not now"}
            </Button>
          </div>
        </form>
      ) : mine?.mayChange === false ? null : (
        <Button variant="outline" onClick={() => setOpen(true)} className="h-11 self-start sm:h-9">
          {mine ? "Change the name" : "Choose a name"}
        </Button>
      )}
    </section>
  );
}
