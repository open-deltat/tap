import { existsSync, readFileSync } from "node:fs";

// Import this in server.ts before any store. Each store loads its file once and then writes its own
// copy over it, and several of them start empty when the file cannot be read. After a crash in the
// middle of a disk problem or a restore gone wrong, that would replace everybody's calendars with
// nothing at the first change. So the server does not start on a file it cannot read.
//
// Only the files the stores read, by name: whatever else lies in the folder is not our business. A
// new store adds its line here. Not guest-mail.json: that store puts a broken file aside by itself,
// because messages that wait are no reason to stop everybody from booking.

/** Where a file is, and the setting that moves it. */
const DATA_FILES = {
  ACCOUNTS_PATH: "./data/accounts.json",
  BOOKING_DETAILS_PATH: "./data/booking-details.json",
  BOOKING_PASSES_PATH: "./data/booking-passes.json",
  CANCELLING_PATH: "./data/cancelling.json",
  IDENTITY_LINKS_PATH: "./data/identity-links.json",
  IMPORTS_PATH: "./data/imports.json",
  LISTING_KEY_PATH: "./data/listing-key.json",
  MEETING_REQUESTS_PATH: "./data/meeting-requests.json",
  OFFLINE_NAMES_PATH: "./data/names-offline.json",
  OPEN_HOLDS_PATH: "./data/open-holds.json",
  PUBLIC_BOOKABLES_PATH: "./data/public-bookables.json",
  PURCHASES_PATH: "./data/purchases.json",
  SAVED_CARDS_PATH: "./data/saved-cards.json",
  SELLER_ACCOUNTS_PATH: "./data/seller-accounts.json",
  SIGN_INS_PATH: "./data/sign-ins.json",
  SIGN_IN_KEYS_PATH: "./data/sign-in-keys.json",
  TAKEN_NAMES_PATH: "./data/names.json",
} as const;

export const dataFiles = (env: Readonly<Record<string, string | undefined>>): string[] =>
  Object.entries(DATA_FILES).map(([setting, usual]) => env[setting]?.trim() || usual);

export const unreadableFiles = (paths: readonly string[]): string[] =>
  paths.filter((path) => {
    if (!existsSync(path)) return false;
    try {
      JSON.parse(readFileSync(path, "utf-8"));
      return false;
    } catch {
      return true;
    }
  });

const broken = unreadableFiles(dataFiles(process.env));
if (broken.length > 0) {
  throw new Error(`Not starting, because these files cannot be read: ${broken.join(", ")}. Restore them from a backup, or move them away to start without what was in them.`);
}
