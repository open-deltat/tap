import { readFileSync } from "node:fs";
import { accountsFile } from "./accounts";
import { blocksFile } from "./blocks";
import { bookingDetailsFile } from "./booking-details";
import { bookingPassesFile } from "./booking-passes";
import { cancellingFile } from "./cancelling";
import { guestMailFile } from "./guest-mail";
import { importsFile } from "./import/imports";
import { meetingRequestsFile } from "./meeting-requests";
import { isDamaged, type Store, type StoreFile } from "./move-files";
import { signInsFile } from "./oidc-store";
import { openHoldsFile } from "./open-holds";
import { publicBookablesFile } from "./public-bookables";
import { purchasesFile } from "./purchases";

// What a site keeps on its disk, by the setting that moves it. Only the files the stores read:
// whatever else lies in the folder is not our business. A new store adds its line here.

/** In the database beside them (database.ts). These are where an older version had them, in one file each. */
const MOVED: Readonly<Record<string, { readonly usual: string; readonly file: StoreFile }>> = {
  ACCOUNTS_PATH: { usual: "./data/accounts.json", file: accountsFile },
  BLOCKS_PATH: { usual: "./data/blocks.json", file: blocksFile },
  BOOKING_DETAILS_PATH: { usual: "./data/booking-details.json", file: bookingDetailsFile },
  BOOKING_PASSES_PATH: { usual: "./data/booking-passes.json", file: bookingPassesFile },
  CANCELLING_PATH: { usual: "./data/cancelling.json", file: cancellingFile },
  GUEST_MAIL_PATH: { usual: "./data/guest-mail.json", file: guestMailFile },
  IMPORTS_PATH: { usual: "./data/imports.json", file: importsFile },
  MEETING_REQUESTS_PATH: { usual: "./data/meeting-requests.json", file: meetingRequestsFile },
  OPEN_HOLDS_PATH: { usual: "./data/open-holds.json", file: openHoldsFile },
  PUBLIC_BOOKABLES_PATH: { usual: "./data/public-bookables.json", file: publicBookablesFile },
  PURCHASES_PATH: { usual: "./data/purchases.json", file: purchasesFile },
  SIGN_INS_PATH: { usual: "./data/sign-ins.json", file: signInsFile },
};

/** Still files: keys and links that somebody copies or writes by hand, and what a few owners set once. */
const FILES = {
  IDENTITY_LINKS_PATH: "./data/identity-links.json",
  LISTING_KEY_PATH: "./data/listing-key.json",
  OFFLINE_NAMES_PATH: "./data/names-offline.json",
  SAVED_CARDS_PATH: "./data/saved-cards.json",
  SELLER_ACCOUNTS_PATH: "./data/seller-accounts.json",
  SIGN_IN_KEYS_PATH: "./data/sign-in-keys.json",
  TAKEN_NAMES_PATH: "./data/names.json",
} as const;

/** Every setting that says where one of these is. */
export const dataSettings: readonly string[] = [...Object.keys(MOVED), ...Object.keys(FILES)];

type Env = Readonly<Record<string, string | undefined>>;
const pathOf = (env: Env, setting: string, usual: string): string => env[setting]?.trim() || usual;

export const movedStores = (env: Env): Store[] => Object.entries(MOVED).map(([setting, { usual, file }]) => ({ path: pathOf(env, setting, usual), file }));

/**
 * The files a site does not start on when one of them cannot be read. Not the messages about bookings:
 * messages that wait are no reason to stop everybody from booking, so a broken one is put aside.
 */
export const dataFiles = (env: Env): string[] => [
  ...movedStores(env).filter(({ file }) => file !== guestMailFile).map(({ path }) => path),
  ...Object.entries(FILES).map(([setting, usual]) => pathOf(env, setting, usual)),
];

export const unreadableFiles = (paths: readonly string[]): string[] => paths.filter((path) => isDamaged(path, () => JSON.parse(readFileSync(path, "utf-8"))));
