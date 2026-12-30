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

/** The visitor's clock is in another zone than this one. */
export const useElsewhere = (timezone: string): boolean =>
  useSyncExternalStore(
    never,
    () => Intl.DateTimeFormat().resolvedOptions().timeZone !== timezone,
    () => false
  );
