import { useLayoutEffect, useRef, useState } from "react";
import { changesBetween } from "../lib/live-news";

/** One read that found something changed. */
export interface LiveChanges {
  /** Another one for each read: as a `key` it starts an animation again. */
  readonly id: number;
  /** What changed, and by how much: below zero means that somebody took something. */
  readonly by: ReadonlyMap<string, number>;
}

const NONE: LiveChanges = { id: 0, by: new Map() };
const SHOWN_MS = 6000;

/**
 * How much of each thing is free, and what of that just changed by itself: somebody booked or
 * cancelled. `about` is what the visitor is looking at. When they look at something else the numbers
 * change too, and that is not news.
 */
export function useLiveChanges(about: string, free: ReadonlyMap<string, number>): LiveChanges {
  const [changes, setChanges] = useState(NONE);
  const before = useRef({ about, free });

  // Before the browser paints, so that the new state and its animation begin in the same picture.
  useLayoutEffect(() => {
    const last = before.current;
    before.current = { about, free };
    if (last.about !== about) return setChanges(NONE);
    const by = changesBetween(last.free, free);
    if (by.size > 0) setChanges(({ id }) => ({ id: id + 1, by }));
  }, [about, free]);

  useLayoutEffect(() => {
    if (changes.by.size === 0) return;
    const timer = setTimeout(() => setChanges(({ id }) => ({ id, by: NONE.by })), SHOWN_MS);
    return () => clearTimeout(timer);
  }, [changes]);

  return changes;
}
