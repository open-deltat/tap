import { useSyncExternalStore } from "react";

// What only the visitor's browser knows. The server renders the page first, so both hooks answer the
// same on the server and in the first render, and the browser's own answer follows. Asked directly
// instead, the two renders differ and React throws the server's page away.

const never = () => () => {};

/** The language to write dates in. English until the browser has answered. */
export const useLocale = (): string =>
  useSyncExternalStore(
    never,
    () => navigator.language,
    () => "en-GB"
  );

/** The zone the visitor's clock is in, or null until the browser has answered. */
export const useOwnZone = (): string | null =>
  useSyncExternalStore(
    never,
    () => Intl.DateTimeFormat().resolvedOptions().timeZone,
    () => null
  );

/** This device has a sheet for sending a link on, as phones do. */
export const useCanShare = (): boolean =>
  useSyncExternalStore(
    never,
    () => "share" in navigator,
    () => false
  );

/** The visitor's clock is in another zone than this one. */
export const useElsewhere = (timezone: string): boolean =>
  useSyncExternalStore(
    never,
    () => Intl.DateTimeFormat().resolvedOptions().timeZone !== timezone,
    () => false
  );
