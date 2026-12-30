import type { SearchQuery } from "@open-deltat/examples/lib/calendar-search";
import { KIND_FILTERS } from "@open-deltat/examples/lib/listings";
import { placeFrom, PLACE_NOT_KNOWN } from "@open-deltat/examples/lib/places";
import { ANY_TIME, clockOf, DAY, isAnyTime, isDay, isTimeZone, minuteOf, type Hours } from "@/components/search/clock";

// The search page keeps what was asked in its address, so Back, reload and a shared link all show
// the same search. This reads the address into the form and into the question the search answers.

export const RANGES_KM = [2, 5, 10, 25, 50, 100] as const;

/** Hours with a name. Their names stand in links people shared, as `time=evening`. */
export const TIMES = {
  any: { label: "Any time", ...ANY_TIME },
  morning: { label: "Morning", from: 0, to: 12 * 60 },
  afternoon: { label: "Afternoon", from: 12 * 60, to: 18 * 60 },
  evening: { label: "Evening", from: 18 * 60, to: DAY },
} as const satisfies Record<string, Hours & { label: string }>;

const WHENS = ["week", "today", "day"] as const;

export interface SearchForm extends Hours {
  readonly near: string;
  readonly km: number;
  readonly kind: (typeof KIND_FILTERS)[number] | null;
  /** The next seven days, today, or `day`. */
  readonly when: (typeof WHENS)[number];
  /** YYYY-MM-DD, used when `when` is "day". */
  readonly day: string;
  /** As typed. Empty is any price. */
  readonly price: string;
  /** As typed. Empty is any number. */
  readonly people: string;
  /** The visitor's time zone, for the examples, which have no place and so no clock. Empty where the browser did not say. */
  readonly zone: string;
}

export type SearchAsk =
  | { readonly state: "nothing asked" }
  | { readonly state: "unclear"; readonly error: string }
  | { readonly state: "asked"; readonly near: string; readonly query: SearchQuery };

export type AddressParams = Readonly<Record<string, string | string[] | undefined>>;

const isTime = (value: string): value is keyof typeof TIMES => Object.hasOwn(TIMES, value);

function hoursFrom(from: string, to: string, time: string): Hours {
  const [start, end] = [minuteOf(from), minuteOf(to)];
  if (start !== null && end !== null && start < end) return { from: start, to: end };
  const named = isTime(time) ? TIMES[time] : ANY_TIME;
  return { from: named.from, to: named.to };
}

export function readForm(params: AddressParams): SearchForm {
  const text = (name: string) => {
    const value = params[name];
    return typeof value === "string" ? value.trim() : "";
  };
  const [zone, day] = [text("zone"), text("day")];
  return {
    near: text("near"),
    km: RANGES_KM.find((km) => String(km) === text("km")) ?? 10,
    kind: KIND_FILTERS.find((kind) => kind === text("kind")) ?? null,
    when: WHENS.find((when) => when === text("when")) ?? "week",
    day: isDay(day) ? day : "",
    ...hoursFrom(text("from"), text("to"), text("time")),
    price: text("price"),
    people: text("people"),
    zone: isTimeZone(zone) ? zone : "",
  };
}

export function askFrom(form: SearchForm): SearchAsk {
  if (form.near === "") return { state: "nothing asked" };
  const place = placeFrom(form.near);
  if (!place) return { state: "unclear", error: PLACE_NOT_KNOWN };
  if (form.when === "day" && form.day === "") return { state: "unclear", error: "Pick a day, or search the next 7 days." };
  const price = form.price === "" ? null : Number(form.price);
  if (price !== null && !Number.isFinite(price)) return { state: "unclear", error: "A price is a number, for example 25." };
  const people = form.people === "" ? null : Number(form.people);
  if (people !== null && !(Number.isInteger(people) && people > 0)) return { state: "unclear", error: "The people are a whole number, for example 2." };
  return {
    state: "asked",
    near: place.label,
    query: {
      lat: place.lat,
      lon: place.lon,
      km: form.km,
      kind: form.kind,
      maxPriceCents: price === null ? null : Math.round(price * 100),
      people,
      day: form.when === "day" ? form.day : null,
      days: form.when === "week" ? 7 : 1,
      from: clockOf(form.from),
      to: clockOf(form.to),
    },
  };
}

export function searchHref(form: SearchForm, page = "/search"): string {
  const params = new URLSearchParams({ near: form.near, km: String(form.km), when: form.when, from: clockOf(form.from), to: clockOf(form.to) });
  if (form.kind) params.set("kind", form.kind);
  if (form.when === "day") params.set("day", form.day);
  if (form.price !== "") params.set("price", form.price);
  if (form.people !== "") params.set("people", form.people);
  if (form.zone !== "") params.set("zone", form.zone);
  return `${page}?${params}`;
}

/** What to try when nothing fits: each loosens one thing the person asked for. */
export function widerSearches(form: SearchForm): { label: string; form: SearchForm }[] {
  const km = RANGES_KM.find((range) => range > form.km);
  return [
    form.kind !== null && { label: "Any kind", change: { kind: null } },
    km !== undefined && { label: `Within ${km} km`, change: { km } },
    form.when !== "week" && { label: "Any of the next 7 days", change: { when: "week" as const } },
    !isAnyTime(form) && { label: "Any time of day", change: ANY_TIME },
    form.price !== "" && { label: "Any price", change: { price: "" } },
    form.people !== "" && { label: "Any number of people", change: { people: "" } },
  ].flatMap((option) => (option ? [{ label: option.label, form: { ...form, ...option.change } }] : []));
}
