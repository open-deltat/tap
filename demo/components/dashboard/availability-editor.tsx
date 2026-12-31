"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Clock, Loader2, Save, Tag } from "lucide-react";
import { WeekHoursEditor } from "@open-deltat/examples/components/week-hours-editor";
import { saveCalendarAvailability } from "@open-deltat/examples/actions/my-bookables";
import type { WeekHours } from "@open-deltat/examples/builder";
import { Button } from "@open-deltat/examples/components/ui/button";
import { Input } from "@open-deltat/examples/components/ui/input";
import { Label } from "@open-deltat/examples/components/ui/label";
import { Picker } from "@open-deltat/examples/components/ui/picker";
import { InfoHint } from "@/components/ui/tooltip";

// Kept in sync with ALLOWED_SLOT_MINUTES in bookable-service (server-only; not imported into the
// client bundle). The server action re-validates against the authoritative list.
export const SLOT_OPTIONS = [15, 30, 60, 90, 120, 150, 180] as const;

/** The lengths to pick from, and the one it has, which can be another when an agent or an old calendar set it. */
export const slotOptions = (minutes: readonly number[], now: number) => [...new Set([...minutes, now])].sort((a, b) => a - b).map((m) => ({ value: m, label: `${m} minutes` }));

export function AvailabilityEditor({
  id,
  initialWeek,
  initialSlotMinutes,
  initialPriceCents,
  currency,
  ownHours,
}: {
  id: string;
  initialWeek: WeekHours;
  initialSlotMinutes: number;
  initialPriceCents: number | null;
  currency: string;
  /** Names of the people or rooms on it that have hours of their own, which these don't change. */
  ownHours: readonly string[];
}) {
  const [week, setWeek] = useState<WeekHours>(initialWeek);
  const [slotMinutes, setSlotMinutes] = useState(initialSlotMinutes);
  const [price, setPrice] = useState(initialPriceCents === null ? "" : (initialPriceCents / 100).toString());
  /** Why the last save was refused. It stays beside the button until the next save. */
  const [refusal, setRefusal] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();

  const save = () => {
    const trimmed = price.trim().replace(",", ".");
    if (trimmed !== "" && !/^\d+(\.\d{1,2})?$/.test(trimmed)) {
      toast.error("Enter a price like 40 or 39.99, or leave it blank for free.");
      return;
    }
    const priceCents = trimmed === "" ? null : Math.round(Number(trimmed) * 100);
    start(async () => {
      const result = await saveCalendarAvailability(id, { week, slotMinutes, priceCents, currency });
      setRefusal(result.ok ? null : result.error);
      if (!result.ok) return;
      toast.success("Availability saved.");
      // The price also decides who can book, which the settings tab shows.
      router.refresh();
    });
  };

  return (
    <div className="flex max-w-xl flex-col gap-6">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="slot-length" className="flex items-center gap-1.5">
            <Clock className="text-muted-foreground size-3.5" />
            Slot length
            <InfoHint>How long each bookable appointment is. A day of open hours is divided into slots of this length.</InfoHint>
          </Label>
          <Picker id="slot-length" value={slotMinutes} options={slotOptions(SLOT_OPTIONS, initialSlotMinutes)} onChange={setSlotMinutes} />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="price" className="flex items-center gap-1.5">
            <Tag className="text-muted-foreground size-3.5" />
            Price per slot ({currency})
            <InfoHint>Shown to bookers. Charging is coming; for now it is displayed, not collected.</InfoHint>
          </Label>
          <Input
            id="price"
            inputMode="decimal"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
            placeholder="Free"
            className="h-11 rounded-xl border-dt-line-strong bg-dt-surface shadow-none sm:h-10 dark:bg-dt-surface"
          />
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <Label className="flex items-center gap-1.5">
          Weekly hours
          <InfoHint>The days and times this calendar is open. Bookers can only take slots inside these windows.</InfoHint>
        </Label>
        {ownHours.length > 0 ? (
          <p className="text-sm text-pretty text-dt-ink-2">
            {new Intl.ListFormat("en-GB").format(ownHours)} {ownHours.length === 1 ? "has" : "have"} hours of their own, under{" "}
            <Link href={`/dashboard/c/${id}?tab=people`} className="font-medium text-dt-ink underline underline-offset-4">
              People or rooms
            </Link>
            .
          </p>
        ) : null}
        <WeekHoursEditor week={week} onChange={setWeek} />
      </div>

      <div className="flex flex-col gap-2">
        <Button type="button" onClick={save} disabled={pending} className="h-11 w-fit sm:h-9">
          {pending ? <Loader2 className="animate-spin" /> : <Save />}
          {pending ? "Saving…" : "Save availability"}
        </Button>
        {refusal && (
          <p role="alert" className="text-destructive text-sm">
            Not saved. {refusal}
          </p>
        )}
      </div>
    </div>
  );
}
