"use client";

import { useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { clockOf, DAY, STEP, type Hours } from "@/components/search/clock";
import { dragged, gripAt, movedTo, type Grip } from "@/components/search/day-drag";
import { css, NO_LIGHT, type Daylight } from "@/components/search/sun";

// One day from midnight to midnight, on which hours are chosen by dragging across it. Its colour is
// the light outside at each hour, so evening is found by looking and not by reading.

/** How near a finger has to come to an end to take it, in pixels. */
const REACH_PX = 22;
const PAGE = 4 * STEP;

export const at = (minute: number): string => `${(minute / DAY) * 100}%`;

/** The light of the day from left to right. */
const skyAcross = (light: Daylight | null): string =>
  `linear-gradient(to right, ${Array.from({ length: 49 }, (_, i) => css((light?.skyOf(i * STEP) ?? NO_LIGHT).low)).join(", ")})`;

/** The day behind everything that lies on it. What was not asked for is in the shade. */
export function Sky({ light, hours, className }: { light: Daylight | null; hours: Hours; className?: string }) {
  return (
    <div aria-hidden className={cn("absolute overflow-hidden", className)} style={{ backgroundImage: skyAcross(light) }}>
      <div className="absolute inset-y-0 left-0 bg-[#07091a]/45" style={{ width: at(hours.from) }} />
      <div className="absolute inset-y-0 right-0 bg-[#07091a]/45" style={{ width: at(DAY - hours.to) }} />
    </div>
  );
}

interface Change {
  readonly hours: Hours;
  readonly onChange: (hours: Hours) => void;
  /** The finger or the key was let go of. */
  readonly onSettle: (hours: Hours) => void;
}

function useDrag({ hours, onChange, onSettle }: Change) {
  const strip = useRef<HTMLDivElement>(null);
  const [hold, setHold] = useState<{ readonly grip: Grip; readonly began: number; readonly hours: Hours } | null>(null);
  const minuteAt = (e: PointerEvent) => {
    const box = strip.current?.getBoundingClientRect();
    return box ? { minute: ((e.clientX - box.left) / box.width) * DAY, reach: (REACH_PX / box.width) * DAY } : null;
  };
  return {
    strip,
    grip: hold?.grip ?? null,
    handlers: {
      onPointerDown: (e: PointerEvent) => {
        const place = minuteAt(e);
        if (!place || e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        setHold({ grip: gripAt(hours, place.minute, place.reach), began: place.minute, hours });
      },
      onPointerMove: (e: PointerEvent) => {
        const place = minuteAt(e);
        if (hold && place) onChange(dragged(hold.hours, hold.grip, hold.began, place.minute));
      },
      onPointerUp: (e: PointerEvent) => {
        const place = minuteAt(e);
        setHold(null);
        if (!hold || !place) return;
        const chosen = dragged(hold.hours, hold.grip, hold.began, place.minute);
        onChange(chosen);
        onSettle(chosen);
      },
      // The page scrolls away under a finger that moves up or down.
      onPointerCancel: () => {
        if (hold) onChange(hold.hours);
        setHold(null);
      },
    },
  };
}

function Thumb({ end, hours, onChange, onSettle }: Change & { end: "from" | "to" }) {
  const minute = hours[end];
  const [min, max] = end === "from" ? [0, hours.to - STEP] : [hours.from + STEP, DAY];
  const onKeyDown = (e: KeyboardEvent) => {
    const by: Record<string, number> = { ArrowLeft: -STEP, ArrowDown: -STEP, ArrowRight: STEP, ArrowUp: STEP, PageDown: -PAGE, PageUp: PAGE, Home: -DAY, End: DAY };
    const step = by[e.key];
    if (step === undefined) return;
    e.preventDefault();
    const next = Math.min(max, Math.max(min, minute + step));
    const chosen = e.shiftKey ? movedTo(hours, hours.from + step) : { ...hours, [end]: next };
    onChange(chosen);
    onSettle(chosen);
  };
  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label={end === "from" ? "From" : "Until"}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={minute}
      aria-valuetext={clockOf(minute)}
      onKeyDown={onKeyDown}
      style={{ left: at(minute) }}
      className="group absolute inset-y-0 z-10 w-11 -translate-x-1/2 cursor-ew-resize outline-none"
    >
      <span className="absolute inset-y-0 left-1/2 w-[3px] -translate-x-1/2 bg-white" />
      <span className="absolute top-1/2 left-1/2 grid h-8 w-4 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-white shadow-[0_0_0_1px_rgb(10_10_15/0.45)]group-focus-visible:ring-[3px] group-focus-visible:ring-[#0a0a0f] group-focus-visible:outline-[3px] group-focus-visible:outline-offset-[3px] group-focus-visible:outline-white">
        <span className="h-3 w-0.5 rounded-full bg-[#0a0a0f]/60" />
      </span>
    </div>
  );
}

export function DayStrip({ light, nowMinute, className, children, ...change }: Change & { light: Daylight | null; nowMinute: number | null; className?: string; children?: ReactNode }) {
  const { strip, grip, handlers } = useDrag(change);
  const { hours } = change;
  return (
    <div
      ref={strip}
      {...handlers}
      role="group"
      aria-label="Time of day"
      className={cn("relative h-14 touch-pan-y select-none", grip === "whole" ? "cursor-grabbing" : grip === "new" ? "cursor-crosshair" : "cursor-pointer", className)}
    >
      <Sky light={light} hours={hours} className="inset-0 rounded-xl" />
      {children}
      {nowMinute !== null ? <Now minute={nowMinute} /> : null}
      <div className={cn("absolute inset-y-0 border-y-[3px] border-white shadow-[0_0_0_1px_rgb(10_10_15/0.45)]", hours.from === 0 && "rounded-l-xl", hours.to === DAY && "rounded-r-xl")} style={{ left: at(hours.from), right: at(DAY - hours.to) }} />
      <Thumb end="from" {...change} />
      <Thumb end="to" {...change} />
    </div>
  );
}

/** This moment, on the day it belongs to. */
export const Now = ({ minute }: { minute: number }) => (
  <div aria-hidden className="absolute inset-y-0 border-l-2 border-dashed border-white/80" style={{ left: at(minute) }} />
);

export function HourMarks({ nowMinute }: { nowMinute: number | null }) {
  return (
    <div aria-hidden className="@container relative h-5 text-xs tabular-nums text-dt-ink-3">
      {[0, 3, 6, 9, 12, 15, 18, 21, 24].map((hour) => {
        const covered = nowMinute !== null && Math.abs(nowMinute - hour * 60) < 150;
        return (
          <span
            key={hour}
            style={{ left: at(hour * 60) }}
            className={cn("absolute top-1", hour === 0 ? "" : hour === 24 ? "-translate-x-full" : "-translate-x-1/2", hour % 6 !== 0 && "@max-lg:hidden", covered && "invisible")}
          >
            {clockOf(hour * 60)}
          </span>
        );
      })}
      {nowMinute !== null ? (
        <span className={cn("absolute top-1 font-medium text-dt-held-ink", nowMinute < 60 ? "" : nowMinute > DAY - 60 ? "-translate-x-full" : "-translate-x-1/2")} style={{ left: at(nowMinute) }}>
          now
        </span>
      ) : null}
    </div>
  );
}
