"use client";

import { useState } from "react";
import Form from "next/form";
import { useFormStatus } from "react-dom";
import { Loader2, Search } from "lucide-react";
import { Button } from "@open-deltat/examples/components/ui/button";
import { Input } from "@open-deltat/examples/components/ui/input";
import { Label } from "@open-deltat/examples/components/ui/label";
import { KindOptions, PlaceField, Select } from "@/components/search/fields";
import { RANGES_KM, TIMES, WHENS, type SearchForm as SearchFields } from "@/components/search/search-request";

/** About 1 km: enough to say what is near, and all of a visitor's position that leaves the browser. */
const VISITOR_DECIMALS = 2;

const FIELD = "flex min-w-0 flex-col gap-1.5";

export function SearchForm({ initial }: { initial: SearchFields }) {
  const [when, setWhen] = useState<string>(initial.when);
  return (
    <Form action="/search" className="flex flex-col gap-4 rounded-3xl border border-dt-line bg-dt-surface p-5 shadow-dt-surface sm:p-6">
      <PlaceField id="near" name="near" label="Near" initial={initial.near} decimals={VISITOR_DECIMALS} />
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
        <div className={`${FIELD} max-sm:col-span-2`}>
          <Label htmlFor="kind">What</Label>
          <Select id="kind" name="kind" defaultValue={initial.kind ?? ""}>
            <option value="">Anything</option>
            <KindOptions groups />
          </Select>
        </div>
        <div className={FIELD}>
          <Label htmlFor="km">How far</Label>
          <Select id="km" name="km" defaultValue={initial.km}>
            {RANGES_KM.map((km) => (
              <option key={km} value={km}>
                {km} km
              </option>
            ))}
          </Select>
        </div>
        <div className={FIELD}>
          <Label htmlFor="people">People</Label>
          <Input id="people" name="people" type="number" inputMode="numeric" min={1} step={1} placeholder="Any" defaultValue={initial.people} className="h-11 sm:h-9" />
        </div>
        <div className={FIELD}>
          <Label htmlFor="price">Price up to</Label>
          <Input id="price" name="price" type="number" inputMode="decimal" min={0} step="any" placeholder="Any" defaultValue={initial.price} className="h-11 sm:h-9" />
        </div>
        <div className={FIELD}>
          <Label htmlFor="when">When</Label>
          <Select id="when" name="when" value={when} onChange={(e) => setWhen(e.target.value)}>
            {Object.entries(WHENS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </Select>
        </div>
        {when === "day" ? (
          <div className={FIELD}>
            <Label htmlFor="day">Day</Label>
            <Input id="day" name="day" type="date" required defaultValue={initial.day} className="h-11 sm:h-9" />
          </div>
        ) : null}
        <div className={FIELD}>
          <Label htmlFor="time">Time of day</Label>
          <Select id="time" name="time" defaultValue={initial.time}>
            {Object.entries(TIMES).map(([value, { label }]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </Select>
        </div>
      </div>
      <SearchButton />
    </Form>
  );
}

function SearchButton() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" className="h-11 sm:h-9 sm:self-start" disabled={pending}>
      {pending ? <Loader2 className="animate-spin" /> : <Search />}
      Search
    </Button>
  );
}
