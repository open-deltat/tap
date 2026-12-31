"use client";

import { Suspense, use, useEffect, useSyncExternalStore, type ReactNode } from "react";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";

/** What the server read for an example's first view, on its way with the page. Null: Δt did not answer. */
export type FirstView<T> = Promise<T | null>;

const never = () => () => {};

/**
 * Shows an example as soon as its first view is here. Only in the browser: the times on it are in the
 * visitor's own time zone and language, which the server does not know.
 */
export function Connected<T>({ first, children }: { first: FirstView<T>; children: (view: T) => ReactNode }) {
  const inBrowser = useSyncExternalStore(never, () => true, () => false);
  if (!inBrowser) return <Connecting />;
  return (
    <Suspense fallback={<Connecting />}>
      <Arrived first={first}>{children}</Arrived>
    </Suspense>
  );
}

function Arrived<T>({ first, children }: { first: FirstView<T>; children: (view: T) => ReactNode }) {
  const view = use(first);
  const failed = view === null;
  useEffect(() => {
    if (failed) toast.error("Failed to connect to Δt. Is it running?");
  }, [failed]);
  if (view === null) {
    return <div className="dt-canvas flex h-full items-center justify-center text-sm text-dt-ink-3">Could not reach Δt.</div>;
  }
  return children(view);
}

function Connecting() {
  return (
    <div className="dt-canvas flex h-full items-center justify-center text-dt-ink-3">
      <div className="flex items-center gap-2 text-sm">
        <Loader2 className="h-4 w-4 animate-spin" />
        Connecting to Δt…
      </div>
    </div>
  );
}
