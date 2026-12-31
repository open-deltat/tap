import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { oneAtATime } from "../lib/one-at-a-time";

const shown = new WeakSet<object>();

/**
 * What an example shows: `first` is what the server sent with the page, and `refresh` reads it again
 * with `read`, which is given what is shown now and should ask the server one question.
 */
export function useView<T extends object>(first: T, read: (now: T) => Promise<T>): readonly [T, () => Promise<void>] {
  const [view, setView] = useState(first);
  const latest = useRef({ view, read });
  latest.current = { view, read };

  const again = useCallback(async () => {
    try {
      setView(await latest.current.read(latest.current.view));
    } catch (err) {
      console.error("could not read again:", err);
      toast.error("Could not reach Δt just now. What you see may be out of date.");
    }
  }, []);
  const [refresh] = useState(() => oneAtATime(again));

  // Going back in the browser shows a page as Next kept it, with the times that were free back then.
  const [old] = useState(() => shown.has(first));
  useEffect(() => {
    shown.add(first);
    if (old) void refresh();
  }, [first, old, refresh]);

  return [view, refresh];
}
