"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { changePeople, removeFloorPlan } from "@open-deltat/examples/actions/my-bookables";
import { Button } from "@open-deltat/examples/components/ui/button";
import type { PeopleList } from "@open-deltat/examples/lib/people-list";
import { isListed } from "@open-deltat/examples/lib/place-times";
import type { BookableRecord } from "@open-deltat/examples/lib/public-bookables";
import { AskFirst } from "@/components/dashboard/ask-first";
import { CopyLink } from "@/components/dashboard/copy-link";
import { changeOf, fromItems, newPerson, type PersonDraft } from "./people-draft";
import { PeopleFields } from "./people-fields";

const NOT_REACHED = { ok: false, error: "We could not reach the server. Try again." } as const;

/** The people or rooms of a calendar, on its page. `list` is null while it has none. */
export function PeopleEditor({ record, list, bookingBase }: { record: BookableRecord; list: PeopleList | null; bookingBase: string }) {
  const [saved, setSaved] = useState<readonly PersonDraft[]>(() => fromItems(list?.items ?? []));
  const [people, setPeople] = useState<readonly PersonDraft[]>(() => (list ? fromItems(list.items) : [newPerson(), newPerson()]));
  const [refusal, setRefusal] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const router = useRouter();
  const onCalendar = new Set(saved.map((p) => p.key));

  const save = async () => {
    if (busy.current) return;
    busy.current = true;
    setSaving(true);
    setRefusal(null);
    // An empty line that was never filled in is nobody.
    const named = people.filter((p) => onCalendar.has(p.key) || p.name.trim() !== "");
    const result = await changePeople(record.id, changeOf(saved, named)).catch(() => NOT_REACHED);
    busy.current = false;
    setSaving(false);
    if (!result.ok) return setRefusal(result.error);
    const now = isListed(result.value) ? fromItems(result.value.floor.items) : [];
    setSaved(now);
    setPeople(now);
    toast.success("Saved. Bookings already made stay as they are.");
    router.refresh();
  };

  const takeAway = async () => {
    const result = await removeFloorPlan(record.id, list?.revision ?? 0);
    if (result.ok) {
      setSaved([]);
      setPeople([newPerson(), newPerson()]);
      router.refresh();
    }
    return result;
  };

  return (
    <div className="flex max-w-xl flex-col gap-6">
      {list ? null : (
        <p className="max-w-prose text-sm text-pretty text-dt-ink-2">
          For a team, a garage&apos;s lifts or meeting rooms: people pick one, or anyone who is free, and each can have hours of their own.
        </p>
      )}
      {/* What is typed while it is being saved would be lost to the answer. */}
      <fieldset disabled={saving} className="min-w-0 rounded-3xl border border-dt-line bg-dt-surface px-4 py-3 sm:px-6 sm:py-4">
        <PeopleFields
          people={people}
          week={record.week}
          currency={record.currency}
          onChange={(next) => {
            setRefusal(null);
            setPeople(next);
          }}
          linkOf={(p) => (onCalendar.has(p.key) && !record.example ? <CopyLink url={`${bookingBase}/b/${p.key}`} name={p.name} /> : null)}
        />
      </fieldset>
      <div className="flex flex-col gap-2">
        <Button type="button" onClick={() => void save()} disabled={saving} className="h-11 w-fit sm:h-9">
          {saving ? <Loader2 className="animate-spin motion-reduce:animate-none" /> : null}
          Save people and rooms
        </Button>
        {refusal ? (
          <p role="alert" className="text-sm text-pretty text-destructive">
            Not saved. {refusal}
          </p>
        ) : null}
      </div>
      {list ? (
        <div className="border-t border-dt-line pt-6">
          <AskFirst
            label="Remove all people and rooms"
            question="Guests then book the calendar itself, in its own hours. With bookings still to come, nothing is removed."
            yes="Yes, remove them"
            run={takeAway}
          />
        </div>
      ) : null}
    </div>
  );
}
