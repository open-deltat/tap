"use client";

import { useMemo, useState, useSyncExternalStore, useTransition } from "react";
import { useRouter } from "next/navigation";
import { placeFrom } from "@open-deltat/examples/lib/places";
import type { Slot } from "@open-deltat/examples/lib/slots";
import { dayKeyIn } from "@/components/booking/open-days";
import { ANY_TIME, dayAfter, minuteIn, type Hours } from "@/components/search/clock";
import { ANYWHERE, firstTry } from "@/components/search/first-try";
import { daylight } from "@/components/search/sun";
import { searchHref, type SearchForm } from "@/components/search/search-request";

const never = () => () => {};

export interface SearchPage {
  /** Where the search lives: /search, or the local page that compares its looks. */
  readonly page: string;
  readonly initial: SearchForm;
  /** When the examples are open, for the search somebody finds in the form. */
  readonly open: readonly Slot[];
  /** The moment, and the time zone of the server, until the browser has said its own. */
  readonly now: number;
  readonly zone: string;
}

/** What is in the form, and the ways to ask it. */
export function useSearch({ page, initial, open, now, zone }: SearchPage) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const inBrowser = useSyncExternalStore(never, () => true, () => false);
  const here = useMemo(() => ({ now, zone: inBrowser ? Intl.DateTimeFormat().resolvedOptions().timeZone : zone }), [inBrowser, now, zone]);
  const asked = initial.near !== "";
  const first = useMemo(() => (inBrowser ? firstTry(here.now, here.zone, open) : ANYWHERE), [inBrowser, here, open]);
  // What somebody changed belongs to the search it was changed on: Back shows the fields of the
  // results it shows.
  const search = JSON.stringify(initial);
  const [changed, setChanged] = useState<{ on: string; form: SearchForm } | null>(null);
  const form = changed?.on === search ? changed.form : asked ? initial : first;

  const today = dayKeyIn(here.now, here.zone);
  const minuteNow = minuteIn(here.now, here.zone);
  const day = form.when === "day" && form.day !== "" ? form.day : today;
  const { near } = form;
  const light = useMemo(() => {
    const clock = Date.parse(today) + minuteNow * 60_000;
    const lightAt = (place: string) => daylight(place, day, Math.round((clock - here.now) / 900_000) / 4);
    // While a place is half typed or unknown, the day is the one where the visitor is.
    return lightAt(near) ?? lightAt(first.near);
  }, [near, first.near, day, today, minuteNow, here]);
  const unknownPlace = asked && near === initial.near && placeFrom(near) === null;

  const set = (change: Partial<SearchForm>) => setChanged({ on: search, form: { ...form, ...change } });
  const ask = (change: Partial<SearchForm> = {}) => {
    const next = { ...form, zone: here.zone, ...change };
    setChanged({ on: search, form: next });
    startTransition(() => router.push(searchHref(next, page), { scroll: false }));
  };

  return {
    form,
    set,
    ask,
    pending,
    asked,
    /** Which search is answered, and whether somebody just asked it here instead of opening a link to it. */
    search,
    askedHere: changed !== null && changed.on !== search && searchHref(changed.form) === searchHref(initial),
    /** The results on the page are those of the form, whatever hours of the day it is on. */
    answered: asked && !unknownPlace && searchHref({ ...form, ...ANY_TIME }) === searchHref({ ...initial, ...ANY_TIME }),
    /** The place in the form was asked about, and is none this site knows. */
    unknownPlace,
    today,
    minuteNow,
    light,
    /** The minute it is now, on the day that is being asked about. */
    nowMinute: day === today && form.when !== "week" ? minuteNow : null,
    day,
    /** A day was picked. Once there are results they follow at once. */
    pickDay: (when: SearchForm["when"], day = "") => (asked ? ask({ when, day }) : set({ when, day })),
    /** Hours were let go of. The results already hold the whole day, so only the address follows. */
    settleHours: (hours: Hours) => {
      if (asked) window.history.replaceState(null, "", searchHref({ ...form, ...hours }, page));
    },
    days: Array.from({ length: 7 }, (_, i) => dayAfter(today, i)),
  };
}

export type Search = ReturnType<typeof useSearch>;
