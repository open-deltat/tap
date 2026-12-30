import type { Outcome } from "./bookable-service";
import type { NameHub } from "./name-hub";
import { REFUSED_NAME, type Holder } from "./name-registry";
import type { Place } from "./name-wire";
import type { BookableRecord, BookableRegistry } from "./public-bookables";
import { placeOf, showsUnderName } from "./under-name";

// The short name of an account on this site, for its owner's calendars here. Who gets which name is
// decided where it is for people's own servers (name-registry.ts). What differs is behind it: these
// calendars are on this site, so their pages and bookings are the ordinary ones.

export interface MyName {
  readonly name: string;
  readonly address: string;
  /** Why it cannot be used, for its owner. Null when it can. */
  readonly offline: string | null;
  /** False when we lend this account no name any more. */
  readonly mayChange: boolean;
}

const NO_NAMES: Outcome<never> = { ok: false, error: "This site does not give out names." };
const NO_CALENDAR: Outcome<never> = { ok: false, error: "Make a calendar first. The name is for your calendars." };

export function createAccountNames({ given, hasName = () => false, registry }: {
  /** Null where names are not given out. */
  readonly given: () => Pick<NameHub, "names" | "addressOf"> | null;
  /** Whether this is a site somebody runs themselves with a name at delt.at, whose page its owner fills. */
  readonly hasName?: () => boolean;
  readonly registry: Pick<BookableRegistry, "get" | "listOwned" | "ownerOf" | "updateOwned">;
}) {
  const holder = (account: string): Holder => ({ kind: "account", account });

  function mine(account: string): MyName | null {
    const site = given();
    const name = site?.names.nameOf(holder(account));
    if (!site || name === undefined) return null;
    const why = site.names.offlineFor(holder(account));
    return { name, address: site.addressOf(name), offline: why && REFUSED_NAME[why], mayChange: why !== "blocked" };
  }

  return {
    on: (): boolean => given() !== null,
    mine,

    /** This account's name from now on. The one it had is given up only when it gets the new one. */
    take(account: string, wanted: string): Outcome<MyName> {
      const site = given();
      if (!site) return NO_NAMES;
      if (registry.listOwned(account).length === 0) return NO_CALENDAR;
      // How often one account can change is limited by the registry itself.
      const claimed = site.names.claim(holder(account), wanted, () => true);
      if (!claimed.ok) return { ok: false, error: REFUSED_NAME[claimed.why] };
      return { ok: true, value: { name: claimed.name, address: site.addressOf(claimed.name), offline: null, mayChange: true } };
    },

    /** Put a calendar on the page of the owner's name, or take it off again. One in search is there anyway. */
    show(owner: string, calendarId: string, shown: unknown): Outcome<BookableRecord> {
      if (given() === null && !hasName()) return NO_NAMES;
      // A server action takes whatever is posted to it, and this is kept.
      if (typeof shown !== "boolean") return { ok: false, error: "Say yes or no: is it shown?" };
      const own = registry.listOwned(owner).find((record) => record.id === calendarId);
      const updated = own?.underName === shown ? own : registry.updateOwned(calendarId, owner, { underName: shown });
      return updated ? { ok: true, value: updated } : { ok: false, error: "You do not own this calendar." };
    },

    /** Whose calendars a name shows. Null for one that is not an account's, is nobody's, or is offline. */
    accountOf(name: string): string | null {
      const holding = given()?.names.holderOf(name);
      return holding?.kind === "account" ? holding.account : null;
    },

    /** All of the owner's calendars, for the owner, and which of them everybody sees. */
    calendars: (account: string) => registry.listOwned(account).map((record) => ({ record, shown: showsUnderName(record) })),

    places: (account: string): Place[] => registry.listOwned(account).filter(showsUnderName).map(placeOf),

    /** A calendar, table or seat on the page of this account's name. Null for any other, without saying that it exists. */
    calendar(account: string, id: string): BookableRecord | null {
      const record = registry.get(id);
      const shown = record?.partOf ? registry.get(record.partOf) : record;
      return record && shown && registry.ownerOf(shown.id) === account && showsUnderName(shown) ? record : null;
    },
  };
}

export type AccountNames = ReturnType<typeof createAccountNames>;
