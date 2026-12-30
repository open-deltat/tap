import { useState } from "react";

const SHOWN_MS = 2_000;

/** Copies a text, and says for a moment how that went. A browser can refuse it. */
export function useCopy(): { readonly state: "idle" | "copied" | "failed"; readonly copy: (text: string) => Promise<void> } {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const copy = async (text: string) => {
    setState(await navigator.clipboard.writeText(text).then(() => "copied" as const).catch(() => "failed" as const));
    setTimeout(() => setState("idle"), SHOWN_MS);
  };
  return { state, copy };
}
