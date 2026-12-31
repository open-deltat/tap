"use client";

import { type ComponentProps, type ReactNode } from "react";
import { CalendarDays, Loader2, LocateFixed, Search as SearchIcon } from "lucide-react";
import { Button } from "@open-deltat/examples/components/ui/button";
import { Input } from "@open-deltat/examples/components/ui/input";
import { Label } from "@open-deltat/examples/components/ui/label";
import { KIND_FILTERS } from "@open-deltat/examples/lib/listings";
import { PLACE_NOT_KNOWN } from "@open-deltat/examples/lib/places";
import { cn } from "@/lib/utils";
import { CityOptions, KindOptions, Select } from "@/components/search/fields";
import { RANGES_KM, TIMES } from "@/components/search/search-request";
import type { Search } from "@/components/search/use-search";
import { useLocate } from "@/components/search/use-locate";

// The fields of the search, one per question, for whichever look puts them on the page.

/** About 1 km: enough to say what is near, and all of a visitor's position that leaves the browser. */
const VISITOR_DECIMALS = 2;

export function SearchFormShell({ search, page, className, children }: { search: Search; page: string; className?: string; children: ReactNode }) {
  return (
    <form
      action={page}
      className={className}
      onSubmit={(e) => {
        e.preventDefault();
        search.ask();
      }}
    >
      {children}
    </form>
  );
}

const FIELD = "flex min-w-0 flex-col gap-1.5";
const CONTROL = "h-11 bg-dt-surface dark:bg-dt-surface";

/** Holds a real search from the start, and one tap selects all of it, so typing replaces it. */
const takeAll = { onFocus: (e: { currentTarget: HTMLInputElement }) => e.currentTarget.select() };

export function NearField({ search }: { search: Search }) {
  const { form, set } = search;
  const { locate, locating, error: notLocated } = useLocate(VISITOR_DECIMALS, (near) => set({ near }));
  const error = notLocated ?? (search.unknownPlace ? PLACE_NOT_KNOWN : null);
  return (
    <div className={FIELD}>
      <Label htmlFor="near">Near</Label>
      <div className="relative">
        <Input
          id="near"
          name="near"
          value={form.near}
          onChange={(e) => set({ near: e.target.value })}
          {...takeAll}
          list="near-cities"
          autoComplete="off"
          required
          maxLength={60}
          aria-invalid={search.unknownPlace || undefined}
          aria-describedby={error ? "near-error" : undefined}
          className={cn(CONTROL, "pr-11 aria-invalid:border-dt-held-ink")}
        />
        <datalist id="near-cities">
          <CityOptions />
        </datalist>
        <Button type="button" variant="ghost" title="Use my location" aria-label="Use my location" className="absolute inset-y-0 right-0 size-11" onClick={locate} disabled={locating}>
          {locating ? <Loader2 className="animate-spin motion-reduce:animate-none" /> : <LocateFixed />}
        </Button>
      </div>
      {error ? (
        <p id="near-error" role="alert" className="text-sm text-dt-held-ink">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function KindField({ search }: { search: Search }) {
  const { form, set } = search;
  return (
    <div className={FIELD}>
      <Label htmlFor="kind">What</Label>
      <Select id="kind" name="kind" value={form.kind ?? ""} onChange={(e) => set({ kind: KIND_FILTERS.find((kind) => kind === e.target.value) ?? null })} className={cn(CONTROL, "sm:h-11")}>
        <option value="">Anything</option>
        <KindOptions groups />
      </Select>
    </div>
  );
}

const CHIP =
  "relative flex h-11 shrink-0 cursor-pointer items-center justify-center rounded-full border border-dt-line-strong px-4 text-sm whitespace-nowrap text-dt-ink-2 transition-colors hover:border-dt-ink-3 hover:text-dt-ink has-checked:border-dt-ink has-checked:bg-dt-ink has-checked:text-dt-on-ink has-focus-visible:ring-[3px] has-focus-visible:ring-dt-accent sm:h-9";

function Chip({ children, ...input }: ComponentProps<"input"> & { children: ReactNode }) {
  return (
    <label className={CHIP}>
      <input type="radio" className="sr-only" {...input} />
      {children}
    </label>
  );
}

const shortDay = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric" });
const farDay = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });

export function DayChips({ search, className }: { search: Search; className?: string }) {
  const { form, pickDay, days, today } = search;
  const other = form.when === "day" && form.day !== "" && !days.includes(form.day);
  const isToday = form.when === "today" || (form.when === "day" && form.day === today);
  return (
    <div role="radiogroup" aria-label="Day" className={cn("-mx-4 flex gap-2 overflow-x-auto px-4 py-1 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:px-0", className)}>
      <Chip name="day-choice" checked={isToday} onChange={() => pickDay("today")}>
        Today
      </Chip>
      {days.slice(1).map((day) => (
        <Chip key={day} name="day-choice" checked={form.when === "day" && form.day === day} onChange={() => pickDay("day", day)}>
          {shortDay.format(Date.parse(day))}
        </Chip>
      ))}
      <Chip name="day-choice" checked={form.when === "week"} onChange={() => pickDay("week")}>
        Any day
      </Chip>
      <label className={cn(CHIP, "gap-2", other && "border-dt-ink bg-dt-ink text-dt-on-ink hover:text-dt-on-ink")}>
        <CalendarDays aria-hidden className="size-4" />
        {other ? farDay.format(Date.parse(form.day)) : "Later"}
        <input
          type="date"
          aria-label="A later day"
          min={today}
          value={other ? form.day : ""}
          onClick={(e) => e.currentTarget.showPicker()}
          onChange={(e) => e.target.value !== "" && pickDay("day", e.target.value)}
          className="absolute inset-0 cursor-pointer text-base opacity-0"
        />
      </label>
    </div>
  );
}

export function PartsOfDay({ search, className }: { search: Search; className?: string }) {
  const { form, set, settleHours } = search;
  return (
    <div role="radiogroup" aria-label="Part of the day" className={cn("flex max-w-sm rounded-full border border-dt-line-strong", className)}>
      {Object.entries(TIMES).map(([name, { label, from, to }]) => (
        <label
          key={name}
          className="relative flex h-11 flex-1 cursor-pointer items-center justify-center rounded-full text-sm text-dt-ink-2 transition-colors hover:text-dt-ink has-checked:bg-dt-ink has-checked:text-dt-on-ink has-focus-visible:ring-[3px] has-focus-visible:ring-dt-accent sm:h-9"
        >
          <input
            type="radio"
            name="part-of-day"
            className="sr-only"
            checked={form.from === from && form.to === to}
            onChange={() => {
              set({ from, to });
              settleHours({ from, to });
            }}
          />
          {label}
        </label>
      ))}
    </div>
  );
}

/** Questions with a sensible answer already, for the few who have another. */
export function MoreFilters({ search, className }: { search: Search; className?: string }) {
  const { form, set } = search;
  return (
    <div className={cn("grid grid-cols-3 gap-3 sm:grid-cols-[6.5rem_5rem_5.5rem]", className)}>
      <div className={FIELD}>
        <Label htmlFor="km">Within</Label>
        <Select id="km" name="km" value={form.km} onChange={(e) => set({ km: RANGES_KM.find((km) => String(km) === e.target.value) ?? form.km })} className={cn(CONTROL, "sm:h-11")}>
          {RANGES_KM.map((km) => (
            <option key={km} value={km}>
              {km} km
            </option>
          ))}
        </Select>
      </div>
      <div className={FIELD}>
        <Label htmlFor="people">People</Label>
        <Input id="people" name="people" type="number" inputMode="numeric" min={1} step={1} placeholder="Any" value={form.people} onChange={(e) => set({ people: e.target.value })} {...takeAll} className={CONTROL} />
      </div>
      <div className={FIELD}>
        <Label htmlFor="price">Price up to</Label>
        <Input id="price" name="price" type="number" inputMode="decimal" min={0} step="any" placeholder="Any" value={form.price} onChange={(e) => set({ price: e.target.value })} {...takeAll} className={CONTROL} />
      </div>
    </div>
  );
}

export function SearchButton({ pending, quiet = false, className }: { pending: boolean; quiet?: boolean; className?: string }) {
  return (
    <Button type="submit" variant={quiet ? "outline" : "default"} aria-busy={pending} className={cn("h-11 px-6", quiet && "bg-dt-surface text-dt-ink", className)}>
      <SearchIcon />
      Search
    </Button>
  );
}
