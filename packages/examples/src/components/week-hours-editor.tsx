"use client";

import { useState } from "react";
import { Check, Copy, Plus, X } from "lucide-react";
import { DropdownMenu, Switch } from "radix-ui";
import { cn } from "@open-deltat/shared/utils";
import { DAY_NAMES, DOW_LABEL, DOW_ORDER, type WeekHours } from "../examples/builder/schedule";
import {
  addRange,
  ALL_DAY,
  canBeAllDay,
  clockOf,
  closeAt,
  closingTimes,
  copyDay,
  DAY,
  hoursOf,
  nextDay,
  openAt,
  openingTimes,
  openLikeOthers,
  readWeek,
  removeRange,
  sameHours,
  timeOptions,
  withDay,
  writeWeek,
  type DayHours,
  type Hours,
} from "../lib/day-hours";
import { Picker } from "./ui/picker";

// The weekly open-hours editor, shared by the Weekly hours demo and every form that asks for opening
// hours. It edits a WeekHours value and nothing else: no saving, no deltat, no knowledge of who owns
// the schedule.

const WORKING_DAYS = [1, 2, 3, 4, 5];
const ICON_BUTTON =
  "relative inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-dt-ink-3 outline-none transition-colors duration-150 after:absolute after:-inset-1 hover:bg-dt-sunken hover:text-dt-ink focus-visible:ring-[3px] focus-visible:ring-dt-ink/20 data-[state=open]:bg-dt-sunken data-[state=open]:text-dt-ink disabled:opacity-40";
const MENU_ITEM =
  "flex min-h-11 cursor-pointer items-center justify-between gap-6 rounded-[10px] px-2.5 text-base outline-none select-none data-highlighted:bg-dt-sunken sm:min-h-9 sm:text-sm";
/** One line of a day, as high as a finger needs on a phone. */
const LINE = "flex h-11 items-center sm:h-10";

/** No time of the day, so it can stand in the list of them. */
const WHOLE_DAY = -1;

export function WeekHoursEditor({ week, onChange, disabled = false }: { week: WeekHours; onChange: (week: WeekHours) => void; disabled?: boolean }) {
  const days = readWeek(week);
  /** What a day had before it was switched off, for whoever switches it on again. */
  const [before, setBefore] = useState<DayHours>({});
  const change = (next: DayHours) => onChange(writeWeek(next));

  const toggle = (dow: number, on: boolean) => {
    if (!on) setBefore({ ...before, [dow]: hoursOf(days, dow) });
    change(withDay(days, dow, on ? (before[dow] ?? openLikeOthers(days, dow)) : []));
  };

  return (
    <div className="max-w-xl divide-y divide-dt-line border-y border-dt-line">
      {DOW_ORDER.map((dow) => {
        const hours = hoursOf(days, dow);
        const open = hours.length > 0;
        const more = addRange(days, dow);
        const adds = more?.adds === "break" ? "Add a break" : "Add more hours";
        const add = more ? (
          <button type="button" disabled={disabled} onClick={() => change(more.days)} className={ICON_BUTTON} aria-label={`${adds} on ${DAY_NAMES[dow]}`} title={adds}>
            <Plus className="size-4" />
          </button>
        ) : null;
        return (
          <div key={dow} role="group" aria-label={DAY_NAMES[dow]} className="flex items-start gap-1 py-1.5">
            <label className={cn(LINE, "shrink-0 cursor-pointer gap-2.5 pr-2 sm:gap-3 sm:pr-5")}>
              <Switch.Root
                checked={open}
                disabled={disabled}
                onCheckedChange={(on) => toggle(dow, on)}
                aria-label={`Open on ${DAY_NAMES[dow]}`}
                className="inline-flex h-5 w-9 shrink-0 items-center rounded-full bg-dt-line-strong p-0.5 outline-none transition-colors duration-150 focus-visible:ring-[3px] focus-visible:ring-dt-ink/20 disabled:opacity-40 data-[state=checked]:bg-dt-ink"
              >
                <Switch.Thumb className="size-4 rounded-full bg-dt-surface shadow-xs transition-transform duration-150 ease-dt data-[state=checked]:translate-x-4 motion-reduce:transition-none" />
              </Switch.Root>
              <span className={cn("w-8 text-[15px] font-medium sm:text-sm", open ? "text-dt-ink" : "text-dt-ink-3")}>{DOW_LABEL[dow]}</span>
            </label>
            {open ? (
              <>
                <div className="flex min-w-0 flex-col gap-1.5">
                  {hours.map((h, i) => (
                    // By where it stands: its times change while it is edited.
                    <div key={i} className={cn(LINE, "gap-1")}>
                      <Range days={days} dow={dow} i={i} hours={h} disabled={disabled} onChange={change} />
                      {hours.length > 1 ? (
                        <button
                          type="button"
                          disabled={disabled}
                          onClick={() => change(removeRange(days, dow, i))}
                          className={ICON_BUTTON}
                          aria-label={`Remove ${clockOf(h.from)} to ${clockOf(h.to)} on ${DAY_NAMES[dow]}`}
                          title="Remove"
                        >
                          <X className="size-4" />
                        </button>
                      ) : null}
                    </div>
                  ))}
                </div>
                <div className="ml-auto flex shrink-0 flex-col justify-between self-stretch">
                  <div className={cn(LINE, "gap-1")}>
                    <span className={cn("contents", hours.length > 1 && "max-sm:hidden")}>{add}</span>
                    <CopyTo days={days} dow={dow} disabled={disabled} onCopy={(to) => change(copyDay(days, dow, to))} />
                  </div>
                  {/* On a phone the first line has no room beside the button that removes it. */}
                  {hours.length > 1 && add ? <div className={cn(LINE, "justify-end sm:hidden")}>{add}</div> : null}
                </div>
              </>
            ) : (
              <span className={cn(LINE, "text-[15px] text-dt-ink-3 sm:text-sm")}>Closed</span>
            )}
          </div>
        );
      })}
    </div>
  );
}

function Range({ days, dow, i, hours, disabled, onChange }: { days: DayHours; dow: number; i: number; hours: Hours; disabled: boolean; onChange: (days: DayHours) => void }) {
  const day = DAY_NAMES[dow];
  const morning = `${DAY_NAMES[nextDay(dow)]} morning`;
  const opening = timeOptions(openingTimes(days, dow, i), morning);
  const closing = timeOptions(closingTimes(days, dow, i), morning);
  return (
    <span className="inline-flex h-11 items-center rounded-xl border border-dt-line-strong bg-dt-surface px-1 sm:h-10">
      <Picker
        bare
        aria-label={`${day} opens`}
        value={hours.from}
        options={canBeAllDay(days, dow) ? [{ value: WHOLE_DAY, label: "All day" }, ...opening] : opening}
        onChange={(from) => onChange(from === WHOLE_DAY ? withDay(days, dow, [ALL_DAY]) : openAt(days, dow, i, from))}
        disabled={disabled}
        className="h-9 px-1.5 sm:h-8 sm:px-2"
      />
      <span className="px-0.5 text-sm text-dt-ink-3">to</span>
      <Picker bare aria-label={`${day} closes`} value={hours.to} options={closing} onChange={(to) => onChange(closeAt(days, dow, i, to))} disabled={disabled} className="h-9 px-1.5 sm:h-8 sm:px-2" />
      {hours.to > DAY ? <span className="sr-only">on {DAY_NAMES[nextDay(dow)]}</span> : null}
    </span>
  );
}

/** Every tap copies at once and the days behind it change, so there is nothing to confirm. */
function CopyTo({ days, dow, disabled, onCopy }: { days: DayHours; dow: number; disabled: boolean; onCopy: (to: readonly number[]) => void }) {
  const others = DOW_ORDER.filter((d) => d !== dow);
  const item = (label: string | undefined, to: readonly number[]) => (
    <DropdownMenu.Item
      key={label}
      onSelect={(e) => {
        // Stays open, for the next day.
        e.preventDefault();
        onCopy(to);
      }}
      className={MENU_ITEM}
    >
      {label}
      {to.every((d) => sameHours(hoursOf(days, d), hoursOf(days, dow))) ? <Check className="size-4 text-dt-accent-ink" aria-label="has these hours" /> : null}
    </DropdownMenu.Item>
  );
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger disabled={disabled} className={ICON_BUTTON} aria-label={`Copy ${DAY_NAMES[dow]} to other days`} title="Copy to other days">
        <Copy className="size-4" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={6}
          collisionPadding={12}
          className="z-50 max-h-(--radix-dropdown-menu-content-available-height) min-w-52 origin-(--radix-dropdown-menu-content-transform-origin) overflow-y-auto rounded-2xl border border-dt-line-strong bg-dt-surface p-1.5 text-dt-ink shadow-dt-float data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=open]:duration-150 motion-reduce:animate-none"
        >
          <DropdownMenu.Label className="px-2.5 pt-1.5 pb-1 text-[13px] text-dt-ink-3">Copy {DAY_NAMES[dow]} to</DropdownMenu.Label>
          {item("Every day", others)}
          {item("Monday to Friday", WORKING_DAYS.filter((d) => d !== dow))}
          <DropdownMenu.Separator className="mx-2.5 my-1 h-px bg-dt-line" />
          {others.map((d) => item(DAY_NAMES[d], [d]))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
