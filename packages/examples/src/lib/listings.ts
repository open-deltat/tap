import type { Outcome } from "./bookable-service";
import { requireDisplayText } from "./display-text";

// What a calendar's owner publishes so that others can find it: what kind of thing it is and where.
// A calendar has none until its owner says so (listing null), and taking it out of search deletes
// this again. Kept in the registry, never in deltat, which knows only time (NOT-02, MODEL-09).
//
// Plain data and checks: the dashboard's form, the search page and the MCP tools all read this file.

/** Group, then kind. A search for a group finds every kind in it. */
export const LISTING_KINDS = {
  sport: {
    label: "Sport",
    kinds: {
      "sport/badminton-court": "Badminton court",
      "sport/football-pitch": "Football pitch",
      "sport/sports-hall": "Sports hall",
      "sport/squash-court": "Squash court",
      "sport/table-tennis": "Table tennis",
      "sport/tennis-court": "Tennis court",
    },
  },
  room: {
    label: "Rooms",
    kinds: {
      "room/event-space": "Event space",
      "room/meeting-room": "Meeting room",
      "room/studio": "Studio",
    },
  },
  health: {
    label: "Health",
    kinds: {
      "health/dentist": "Dentist",
      "health/doctor": "Doctor",
      "health/physiotherapist": "Physiotherapist",
    },
  },
  beauty: {
    label: "Beauty",
    kinds: {
      "beauty/hairdresser": "Hairdresser",
      "beauty/massage": "Massage",
    },
  },
  food: {
    label: "Food",
    kinds: { "food/restaurant-table": "Restaurant table" },
  },
  culture: {
    label: "Cinema and theatre",
    kinds: {
      "culture/cinema-seat": "Cinema seat",
      "culture/theatre-seat": "Theatre seat",
    },
  },
  service: {
    label: "Services",
    kinds: {
      "service/consultation": "Consultation",
      "service/lesson": "Lesson",
      "service/repair": "Repair",
    },
  },
} as const;

type Groups = typeof LISTING_KINDS;
export type KindGroup = keyof Groups;
export type ListingKind = { [G in KindGroup]: keyof Groups[G]["kinds"] }[KindGroup];

const KIND_LABELS = new Map<string, string>(Object.values(LISTING_KINDS).flatMap((g) => Object.entries(g.kinds)));

export const isListingKind = (value: unknown): value is ListingKind => typeof value === "string" && KIND_LABELS.has(value);
export const isKindGroup = (value: unknown): value is KindGroup => typeof value === "string" && Object.hasOwn(LISTING_KINDS, value);

/** Every kind, for a tool that needs the list. */
export const KIND_NAMES: readonly ListingKind[] = [...KIND_LABELS.keys()].filter(isListingKind);
/** Every kind and every group, which is what a search can ask for. */
export const KIND_FILTERS: readonly (KindGroup | ListingKind)[] = [...Object.keys(LISTING_KINDS).filter(isKindGroup), ...KIND_NAMES];

export const kindLabel = (kind: ListingKind): string => KIND_LABELS.get(kind) ?? kind;

export const kindMatches = (kind: ListingKind, filter: KindGroup | ListingKind): boolean =>
  kind === filter || kind.startsWith(`${filter}/`);

export interface Listing {
  readonly kind: ListingKind;
  /** The words people read, e.g. "Sporthalle Süd, Cologne". */
  readonly place: string;
  readonly lat: number;
  readonly lon: number;
  /**
   * The place's own website, as `https://<host>/`. Naming it is the owner's yes to being shown in
   * other servers' searches too, which ask for a link from it (website-links.ts).
   */
  readonly website?: string;
}

export interface ListingInput {
  readonly kind: string;
  readonly place: string;
  readonly lat: number;
  readonly lon: number;
  /** As typed: "tennisclub.de" will do. Blank or left out: found on this site only. */
  readonly website?: string;
}

export const MAX_PLACE_LENGTH = 120;

/** About 100 m: enough to find a door, and all an owner gives away about where they stood. */
export const POSITION_DECIMALS = 3;

export const isLatitude = (n: number): boolean => Number.isFinite(n) && n >= -90 && n <= 90;
export const isLongitude = (n: number): boolean => Number.isFinite(n) && n >= -180 && n <= 180;

export const roundTo = (n: number, decimals: number): number => Number(n.toFixed(decimals));

/** A stored listing as this version understands it. Anything else reads as not listed. */
export function isListing(value: unknown): value is Listing {
  if (typeof value !== "object" || value === null) return false;
  const l = value as Record<string, unknown>;
  return (
    isListingKind(l.kind) &&
    typeof l.place === "string" &&
    typeof l.lat === "number" &&
    typeof l.lon === "number" &&
    isLatitude(l.lat) &&
    isLongitude(l.lon) &&
    (l.website === undefined || typeof l.website === "string")
  );
}

const WEBSITE_UNCLEAR = "A website is the address of its front page, for example tennisclub.de.";

/** The front page of a typed website; undefined for none. */
function websiteFrom(typed: string | undefined): Outcome<string | undefined> {
  const text = typed?.trim() ?? "";
  if (text === "") return { ok: true, value: undefined };
  const address = text.includes("://") ? text : `https://${text}`;
  const host = URL.canParse(address) ? new URL(address).hostname : "";
  return host.includes(".") && host.length <= 253 ? { ok: true, value: `https://${host}/` } : { ok: false, error: WEBSITE_UNCLEAR };
}

export function checkListing(input: ListingInput): Outcome<Listing> {
  if (!isListingKind(input.kind)) return { ok: false, error: `Pick a kind from the list: ${KIND_NAMES.join(", ")}.` };
  if (!isLatitude(input.lat) || !isLongitude(input.lon)) {
    return { ok: false, error: "A position is a latitude from -90 to 90 and a longitude from -180 to 180." };
  }
  const website = websiteFrom(input.website);
  if (!website.ok) return website;
  try {
    return {
      ok: true,
      value: {
        ...(website.value && { website: website.value }),
        kind: input.kind,
        place: requireDisplayText(input.place, { field: "place", maxLength: MAX_PLACE_LENGTH }),
        lat: roundTo(input.lat, POSITION_DECIMALS),
        lon: roundTo(input.lon, POSITION_DECIMALS),
      },
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "That place will not work." };
  }
}
