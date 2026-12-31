"use client";

import { useState, type ComponentProps } from "react";
import { ChevronDown, Loader2, LocateFixed } from "lucide-react";
import { Button } from "@open-deltat/examples/components/ui/button";
import { Input } from "@open-deltat/examples/components/ui/input";
import { Label } from "@open-deltat/examples/components/ui/label";
import { LISTING_KINDS } from "@open-deltat/examples/lib/listings";
import { CITIES } from "@open-deltat/examples/lib/places";
import { useLocate } from "@/components/search/use-locate";
import { cn } from "@/lib/utils";

// The fields the search and the dashboard's listing form share.

export function Select({ className, ...props }: ComponentProps<"select">) {
  return (
    <div className="relative">
      <select
        className={cn(
          "border-input dark:bg-input/30 focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:border-destructive h-11 w-full min-w-0 appearance-none truncate rounded-md border bg-transparent pr-9 pl-3 text-base shadow-xs outline-none focus-visible:ring-[3px] sm:h-9 md:text-sm dark:[&_optgroup]:bg-dt-surface dark:[&_option]:bg-dt-surface",
          className
        )}
        {...props}
      />
      <ChevronDown aria-hidden className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-dt-ink-3" />
    </div>
  );
}

/** Every kind, under its group. With `groups`, a group of several can be picked as a whole. */
export function KindOptions({ groups = false }: { groups?: boolean }) {
  return Object.entries(LISTING_KINDS).map(([group, { label, kinds }]) => (
    <optgroup key={group} label={label}>
      {groups && Object.keys(kinds).length > 1 ? <option value={group}>{`${label}: all`}</option> : null}
      {Object.entries(kinds).map(([kind, name]) => (
        <option key={kind} value={kind}>
          {name}
        </option>
      ))}
    </optgroup>
  ));
}

export const CityOptions = () => CITIES.map((city) => <option key={city.name} value={city.name} />);

/** A city from the bundled list, coordinates, or where the person is. No map service is asked. */
export function PlaceField({ id, label, name, initial, decimals }: { id: string; label: string; name: string; initial: string; decimals: number }) {
  const [value, setValue] = useState(initial);
  const { locate, locating, error } = useLocate(decimals, setValue);

  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex gap-2">
        <Input
          id={id}
          name={name}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          list={`${id}-cities`}
          placeholder="Cologne, or 50.94, 6.96"
          autoComplete="off"
          required
          maxLength={60}
          aria-describedby={error ? `${id}-error` : undefined}
          className="h-11 sm:h-9"
        />
        <datalist id={`${id}-cities`}>
          <CityOptions />
        </datalist>
        <Button type="button" variant="outline" className="h-11 sm:h-9" onClick={locate} disabled={locating} aria-label="Use my location">
          {locating ? <Loader2 className="animate-spin" /> : <LocateFixed />}
          <span className="max-sm:hidden">Use my location</span>
        </Button>
      </div>
      {error ? (
        <p id={`${id}-error`} role="alert" className="text-sm text-dt-held-ink">
          {error}
        </p>
      ) : null}
    </div>
  );
}
