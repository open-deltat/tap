import type { SearchQuery } from "@open-deltat/examples/lib/calendar-search";
import { KIND_FILTERS } from "@open-deltat/examples/lib/listings";
import { placeFrom, PLACE_NOT_KNOWN } from "@open-deltat/examples/lib/places";

// The search page keeps what was asked in its address, so Back, reload and a shared link all show
// the same search. This reads the address into the form and into the question the search answers.

export const RANGES_KM = [2, 5, 10, 25, 50, 100] as const;

export const TIMES = {
  any: { label: "Any time", from: "00:00", to: "24:00" },
  morning: { label: "Before 12:00", from: "00:00", to: "12:00" },
  afternoon: { label: "12:00 to 18:00", from: "12:00", to: "18:00" },
  evening: { label: "After 18:00", from: "18:00", to: "24:00" },
} as const;

export const WHENS = { week: "Next 7 days", today: "Today", day: "Pick a day" } as const;

type When = keyof typeof WHENS;
type Time = keyof typeof TIMES;

export interface SearchForm {
  readonly near: string;
  readonly km: number;
  readonly kind: (typeof KIND_FILTERS)[number] | null;
  readonly when: When;
  /** YYYY-MM-DD, used when `when` is "day". */
  readonly day: string;
  readonly time: Time;
  /** As typed. Empty is any price. */
  readonly price: string;
  /** As typed. Empty is any number. */
  readonly people: string;
}

export type SearchAsk =
  | { readonly state: "nothing asked" }
  | { readonly state: "unclear"; readonly error: string }
  | { readonly state: "asked"; readonly near: string; readonly query: SearchQuery };

export type AddressParams = Readonly<Record<string, string | string[] | undefined>>;

const isWhen = (value: string): value is When => Object.hasOwn(WHENS, value);
const isTime = (value: string): value is Time => Object.hasOwn(TIMES, value);

export function readForm(params: AddressParams): SearchForm {
  const text = (name: string) => {
    const value = params[name];
    return typeof value === "string" ? value.trim() : "";
  };
  const [when, time] = [text("when"), text("time")];
  return {
    near: text("near"),
    km: RANGES_KM.find((km) => String(km) === text("km")) ?? 10,
    kind: KIND_FILTERS.find((kind) => kind === text("kind")) ?? null,
    when: isWhen(when) ? when : "week",
    day: text("day"),
    time: isTime(time) ? time : "any",
    price: text("price"),
    people: text("people"),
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
      from: TIMES[form.time].from,
      to: TIMES[form.time].to,
    },
  };
}

export function searchHref(form: SearchForm): string {
  const params = new URLSearchParams({ near: form.near, km: String(form.km), when: form.when, time: form.time });
  if (form.kind) params.set("kind", form.kind);
  if (form.when === "day") params.set("day", form.day);
  if (form.price !== "") params.set("price", form.price);
  if (form.people !== "") params.set("people", form.people);
  return `/search?${params}`;
}

/** What to try when nothing fits: each loosens one thing the person asked for. */
export function widerSearches(form: SearchForm): { label: string; href: string }[] {
  const km = RANGES_KM.find((range) => range > form.km);
  return [
    km !== undefined && { label: `Within ${km} km`, change: { km } },
    form.when !== "week" && { label: "Next 7 days", change: { when: "week" as const } },
    form.time !== "any" && { label: "Any time of day", change: { time: "any" as const } },
    form.price !== "" && { label: "Any price", change: { price: "" } },
    form.people !== "" && { label: "Any number of people", change: { people: "" } },
    form.kind !== null && { label: "Any kind", change: { kind: null } },
  ].flatMap((option) => (option ? [{ label: option.label, href: searchHref({ ...form, ...option.change }) }] : []));
}
