"use client";

import { useEffect, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { useStageMode } from "../components/stage-mode";
import { readAsked, withAsked, type Asked } from "../lib/asked";

/** What a page of ours hears from an example it shows in a frame, so that its own address follows (example-frame.tsx). */
export interface PickedInFrame {
  readonly picked: string;
}

/** An example inside another page (the landing) has no address of its own. */
const useHasAddress = () => useStageMode() !== "inline";

/**
 * What the address asked for when the example opened. Read in the browser and not taken from the
 * server's first view, because going back shows that view again as it was read for an older address.
 */
export function useAsked(): Asked {
  const params = useSearchParams();
  const hasAddress = useHasAddress();
  const [asked] = useState(() => readAsked(hasAddress ? Object.fromEntries(params) : {}));
  return asked;
}

/**
 * Keeps in the address what the visitor picked, so that a copied link or a reload shows the same.
 * Leave out what they did not pick: whoever opens the link gets the best suggestion of that moment.
 * No step in the browser's history, or going back would take one press for every click.
 */
export function useAddress(picked: Partial<Asked>): void {
  const path = usePathname();
  const search = withAsked(useSearchParams().toString(), picked);
  const hasAddress = useHasAddress();
  useEffect(() => {
    if (!hasAddress) return;
    if (search !== window.location.search) window.history.replaceState(null, "", `${path}${search}${window.location.hash}`);
    // Only a page of ours gets it, whoever else shows the example in a frame.
    if (window.parent !== window) window.parent.postMessage({ picked: search } satisfies PickedInFrame, window.location.origin);
  }, [hasAddress, path, search]);
}
