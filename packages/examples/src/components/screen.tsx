"use client";

import { useId } from "react";

/** The curved screen on the dark band, with its light falling towards the seats below it. */
export function Screen() {
  const id = useId();
  const curve = "M24 52 Q200 2 376 52";
  return (
    <svg aria-hidden viewBox="0 0 400 100" preserveAspectRatio="none" className="mx-auto block h-20 w-full max-w-[38rem] overflow-visible sm:h-28">
      <defs>
        <linearGradient id={`${id}line`}>
          <stop offset="0" stopColor="#7dd3fc" />
          <stop offset="0.5" stopColor="#ecfeff" />
          <stop offset="1" stopColor="#a7f3d0" />
        </linearGradient>
        <linearGradient id={`${id}light`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#a5f3fc" stopOpacity="0.45" />
          <stop offset="1" stopColor="#5eead4" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={`${curve} L400 100 L0 100 Z`} fill={`url(#${id}light)`} />
      <path d={curve} fill="none" stroke={`url(#${id}line)`} strokeOpacity="0.3" strokeWidth="16" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      <path d={curve} fill="none" stroke={`url(#${id}line)`} strokeWidth="5" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
