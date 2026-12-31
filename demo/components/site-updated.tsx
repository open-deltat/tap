"use client";

import { useEffect } from "react";
import { toast } from "sonner";

// A page that was open while the site was updated can no longer reach it: every button on it goes
// unanswered until it is loaded again, and a restaurant's tablet stays open for weeks. It says so and
// leaves the moment to the person, who may be typing.

const LOOK_EVERY_MS = 30_000;

/** Null when nobody answers, which is how the update itself looks. */
const buildNow = (): Promise<string | null> =>
  fetch("/api/build", { cache: "no-store" }).then(
    async (res) => (res.ok && !res.redirected && (await res.text())) || null,
    () => null
  );

export function SiteUpdated() {
  useEffect(() => {
    let loaded: string | null = null;
    const look = async () => {
      if (document.visibilityState !== "visible") return;
      const now = await buildNow();
      loaded ??= now;
      if (now === null || now === loaded) return;
      toast.warning("The site was updated while this page was open.", {
        id: "site-updated",
        description: "Reload it before you go on.",
        duration: Infinity,
        action: { label: "Reload", onClick: () => window.location.reload() },
      });
    };
    void look();
    const timer = setInterval(look, LOOK_EVERY_MS);
    document.addEventListener("visibilitychange", look);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", look);
    };
  }, []);
  return null;
}
