// Every number that keeps one person, one calendar or one owner from taking more than a fair share, in
// one place. As they stand here they are delt.at's. Whoever runs their own site changes any of them with
// the setting of that name (docs/self-host), and lifts a count with `none`.
//
// Without server imports, because the browser checks an owner's rules with the same numbers. It has no
// settings, so the page hands it the ones that are set (demo/app/layout.tsx).

/** `none`: more than any site gets to, and still a number that can be compared and written out. */
export const NO_LIMIT = 1_000_000_000;

interface Limit {
  readonly setting: string;
  readonly usual: number;
  /** For what is a size of work and not a count: the most that can be set, so `none` cannot be. */
  readonly highest?: number;
}

export const COUNTS = {
  /** Upcoming bookings of one person on one calendar, unless its owner says otherwise. */
  bookingsPerPerson: { setting: "LIMIT_BOOKINGS_PER_PERSON", usual: 5 },
  /** Upcoming bookings of one account on everybody else's calendars together. */
  bookingsPerAccount: { setting: "LIMIT_BOOKINGS_PER_ACCOUNT", usual: 100 },
  /** Open holds of one account on the whole site. Two, to keep one time while looking at another. */
  openHolds: { setting: "LIMIT_OPEN_HOLDS", usual: 2 },
  /** Holds in an hour: of one account, or of one address without one. */
  holdsPerHour: { setting: "LIMIT_HOLDS_PER_HOUR", usual: 20 },
  /** The same for all accounts at one address, where anybody signs up with whatever they type. One every 90 seconds: a clubhouse gets through a busy evening. */
  holdsPerHourAddress: { setting: "LIMIT_HOLDS_PER_HOUR_ADDRESS", usual: 40 },
  /** The same for everybody without an account together. */
  holdsPerHourVisitors: { setting: "LIMIT_HOLDS_PER_HOUR_VISITORS", usual: 600 },
  /** Meeting requests of one person that wait for an answer: on one calendar, and on all of them. */
  requestsPerCalendar: { setting: "LIMIT_REQUESTS_PER_CALENDAR", usual: 3 },
  requestsPerPerson: { setting: "LIMIT_REQUESTS_PER_PERSON", usual: 10 },
  /** The highest number an owner can write into a rule: a person's bookings, and a calendar's in a day or a week. */
  ruleCount: { setting: "LIMIT_RULE_COUNT", usual: 1_000 },
  /** Tables or seats in one booking: one statement in deltat, and one message that names them all. */
  together: { setting: "LIMIT_TOGETHER", usual: 10, highest: 100 },
  /** Open hours are written out this far, and read by everybody who opens the page. */
  daysAhead: { setting: "LIMIT_DAYS_AHEAD", usual: 365, highest: 3_650 },
  noticeDays: { setting: "LIMIT_NOTICE_DAYS", usual: 90, highest: 3_650 },
  calendarsPerOwner: { setting: "LIMIT_CALENDARS_PER_OWNER", usual: 20 },
  calendars: { setting: "LIMIT_CALENDARS", usual: 5_000 },
  /**
   * Who booked, on the whole site. Not for the disk: once a day all of them are read at once to delete
   * the old ones. On a laptop that is 0.4 s and 0.4 GB for 100,000, and 1 s and 1 GB for 300,000, in
   * which the site answers nobody.
   */
  records: { setting: "LIMIT_RECORDS", usual: 100_000 },
  /** The same for one calendar with its tables: a hundred bookings a day, and sixty days ahead, with room to spare. */
  recordsPerCalendar: { setting: "LIMIT_RECORDS_PER_CALENDAR", usual: 10_000 },
  /** The same for all calendars of one owner. */
  recordsPerOwner: { setting: "LIMIT_RECORDS_PER_OWNER", usual: 25_000 },
  /** Bookings one account can bring over from old calendars, in all and so also into one. */
  importedBookings: { setting: "LIMIT_IMPORTED_BOOKINGS", usual: 5_000 },
  /** Old calendars one account can bring over in a day. Looking at one first is not counted. */
  importsPerDay: { setting: "LIMIT_IMPORTS_PER_DAY", usual: 10 },
  /** Meeting requests of one account in an hour, each of them a message to an owner. */
  requestsPerHour: { setting: "LIMIT_REQUESTS_PER_HOUR", usual: 30 },
  /**
   * Whoever is over a number per hour is blocked for this long, and twice as long each time it happens
   * again (blocks.ts). `none`: nobody is, and they wait for the hour to end.
   */
  blockFirstSeconds: { setting: "LIMIT_BLOCK_FIRST_SECONDS", usual: 30 },
  /** No block that comes by itself is longer. A week. */
  blockLongestHours: { setting: "LIMIT_BLOCK_LONGEST_HOURS", usual: 168, highest: 8_760 },
  /** After so long without a new one, the next block is the first again. */
  blockQuietHours: { setting: "LIMIT_BLOCK_QUIET_HOURS", usual: 168, highest: 8_760 },
  /** Both of these for an internet address, which many people can share. */
  blockAddressHours: { setting: "LIMIT_BLOCK_ADDRESS_HOURS", usual: 1, highest: 24 },
} as const satisfies Record<string, Limit>;

type Name = keyof typeof COUNTS;

const SLOT_SETTING = "LIMIT_SLOT_MINUTES";
const SLOT_MINUTES: readonly number[] = [5, 10, 15, 20, 30, 45, 60, 90, 120, 150, 180];

export type SiteLimits = { readonly [N in Name]: number } & {
  /** The lengths one booking can have. Whole minutes, so nobody books for a second. */
  readonly slotMinutes: readonly number[];
};

type Settings = Readonly<Record<string, string | undefined>>;

const wholeIn = (text: string, most: number): number | null => {
  const n = Number(text);
  return Number.isInteger(n) && n >= 1 && n <= most ? n : null;
};

/** A setting that cannot be read leaves the usual number, and `complain` hears of it: a typo must not lift a limit or stop the site. */
export function siteLimits(settings: Settings, complain: (problem: string) => void = () => {}): SiteLimits {
  const textOf = (name: string) => settings[name]?.trim() || undefined;
  const numberFor = ({ setting, usual, highest }: Limit): number => {
    const text = textOf(setting);
    if (text === undefined) return usual;
    const canLift = highest === undefined;
    const read = canLift && text === "none" ? NO_LIMIT : wholeIn(text, highest ?? NO_LIMIT);
    if (read === null) complain(`${setting} has to be a whole number from 1${canLift ? ', or "none"' : ` to ${highest}`}. It stays at ${usual}.`);
    return read ?? usual;
  };
  const slotMinutes = (): readonly number[] => {
    const text = textOf(SLOT_SETTING);
    if (text === undefined) return SLOT_MINUTES;
    const read = text.split(",").map((part) => wholeIn(part.trim(), 1_440));
    const good = read.filter((n) => n !== null);
    if (good.length === read.length) return [...new Set(good)].sort((a, b) => a - b);
    complain(`${SLOT_SETTING} has to be whole minutes with commas between them, each from 1 to 1440. It stays at ${SLOT_MINUTES.join(",")}.`);
    return SLOT_MINUTES;
  };
  // What `fromEntries` forgets: the keys are those of COUNTS, and each has a number.
  const counts = Object.fromEntries(Object.entries(COUNTS).map(([name, limit]) => [name, numberFor(limit)])) as { [N in Name]: number };
  return { ...counts, slotMinutes: slotMinutes() };
}

/** The settings that are there, as the page hands them to the browser. Undefined where all numbers are the usual ones. */
export function limitSettings(settings: Settings): string | undefined {
  const names = [...Object.values(COUNTS).map((limit) => limit.setting), SLOT_SETTING];
  const there = names.flatMap((name) => (settings[name]?.trim() ? [[name, settings[name]] as const] : []));
  return there.length > 0 ? JSON.stringify(Object.fromEntries(there)) : undefined;
}

/** Our own page wrote it, from settings that were read as text. */
const settingsOfPage = (): Settings => JSON.parse(globalThis.document?.documentElement?.dataset?.limits ?? "{}");

export const LIMITS: SiteLimits = typeof document === "undefined" ? siteLimits(process.env, (problem) => console.warn(problem)) : siteLimits(settingsOfPage());
