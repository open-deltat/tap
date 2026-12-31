import { useLayoutEffect, useRef, type ReactNode } from "react";
import { cn } from "@open-deltat/shared/utils";

/**
 * A row as wide as the page, which fades out at both sides and keeps what is picked in it
 * (`aria-pressed`) in the middle. Leave 4rem free at its ends, or the first and the last thing in it
 * are faded too. Another mask in `className` replaces the fade.
 */
export function FadingRow({ label, picked, className, children }: { label: string; picked: string; className?: string; children: ReactNode }) {
  const row = useRef<HTMLDivElement>(null);
  const isPlaced = useRef(false);
  useLayoutEffect(() => {
    const box = row.current;
    const button = box?.querySelector("[aria-pressed=true]");
    if (!box || !button) return;
    const [outer, inner] = [box.getBoundingClientRect(), button.getBoundingClientRect()];
    const left = box.scrollLeft + inner.left - outer.left - (outer.width - inner.width) / 2;
    box.scrollTo({ left, behavior: isPlaced.current ? "auto" : "instant" });
    isPlaced.current = true;
  }, [picked]);
  return (
    <div
      ref={row}
      role="group"
      aria-label={label}
      className={cn(
        "scroll-smooth [mask-image:linear-gradient(to_right,transparent,#000_4rem,#000_calc(100%-4rem),transparent)] [scrollbar-width:none] motion-reduce:scroll-auto",
        className
      )}
    >
      {children}
    </div>
  );
}
