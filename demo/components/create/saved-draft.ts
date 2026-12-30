import { useMemo, useSyncExternalStore } from "react";
import { EMPTY_DRAFT, type Draft } from "./draft";

// The draft lives in this browser tab, so signing in, which leaves the site, or a reload loses
// nothing that was typed. It is gone once the calendar is made or the tab is closed.

/** Another number when Draft changes its shape, so that an old one is never read as a new one. */
const KEY = "new-calendar-1";

/** Where the browser lets a site keep nothing, the draft still lasts as long as the page. */
const page: { text: string | null } = { text: null };
const listeners = new Set<() => void>();

function read(): string | null {
  try {
    return sessionStorage.getItem(KEY);
  } catch {
    return page.text;
  }
}

function write(text: string | null) {
  page.text = text;
  try {
    if (text === null) sessionStorage.removeItem(KEY);
    else sessionStorage.setItem(KEY, text);
  } catch {
    // It is in `page`.
  }
  for (const heard of listeners) heard();
}

const listen = (heard: () => void) => {
  listeners.add(heard);
  return () => listeners.delete(heard);
};

export const saveDraft = (draft: Draft) => write(JSON.stringify(draft));
export const forgetDraft = () => write(null);

/** What was typed in this tab. Empty on the server and in the first render. */
export function useDraft(): Draft {
  const text = useSyncExternalStore(listen, read, () => null);
  return useMemo(() => (text === null ? EMPTY_DRAFT : (JSON.parse(text) as Draft)), [text]);
}
