"use client";

import { useEffect, useState, type ReactNode } from "react";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Minus, Move, Plus, Rotate3d } from "lucide-react";
import { cn } from "@open-deltat/shared/utils";
import type { StadiumScene, ViewState } from "./scene/stadium-scene";

/** Everything a hand can do in the picture, as buttons. */
export function CameraControls({ scene, view }: { scene: StadiumScene | null; view: ViewState }) {
  const [swapped, setSwapped] = useState<"turn" | "move" | null>(null);
  const drags = swapped ?? (view.near ? "move" : "turn");
  // Choosing by hand lasts until the distance changes what makes sense.
  useEffect(() => setSwapped(null), [view.near]);
  useEffect(() => scene?.dragDoes(swapped), [scene, swapped]);

  const seated = view.place === "seat";
  const verb = seated ? "Look" : drags === "turn" ? "Turn" : "Move";
  return (
    <div role="toolbar" aria-label="Camera" className="pointer-events-auto flex items-center rounded-full border border-dt-line bg-dt-raised p-1 shadow-dt-float backdrop-blur-xl backdrop-saturate-150">
      {!seated && (
        <>
          <Tool label={drags === "turn" ? "Drag to move instead of turning" : "Drag to turn instead of moving"} onPress={() => setSwapped(drags === "turn" ? "move" : "turn")}>
            {drags === "turn" ? <Rotate3d /> : <Move />}
          </Tool>
          <Divider />
        </>
      )}
      <Tool label={`${verb} left`} onPress={() => scene?.nudge(-1, 0)}><ArrowLeft /></Tool>
      <Tool label={`${verb} right`} onPress={() => scene?.nudge(1, 0)}><ArrowRight /></Tool>
      <Tool label={`${verb} up`} onPress={() => scene?.nudge(0, 1)}><ArrowUp /></Tool>
      <Tool label={`${verb} down`} onPress={() => scene?.nudge(0, -1)}><ArrowDown /></Tool>
      <Divider />
      <Tool label="Zoom out" onPress={() => scene?.zoomBy(1.6)}><Minus /></Tool>
      <Tool label="Zoom in" onPress={() => scene?.zoomBy(1 / 1.6)}><Plus /></Tool>
    </div>
  );
}

function Tool({ label, onPress, children }: { label: string; onPress(): void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onPress}
      className="flex size-11 items-center justify-center rounded-full text-dt-ink-2 transition-[background-color,color,transform] duration-150 hover:bg-dt-taken hover:text-dt-ink active:scale-[0.94] sm:size-9 [&>svg]:size-[17px]"
    >
      {children}
    </button>
  );
}

const Divider = () => <span aria-hidden className="mx-0.5 h-5 w-px bg-dt-line" />;

/** A button that floats over the picture. */
export function FloatingPill({ onPress, disabled, className, children }: { onPress(): void; disabled?: boolean; className?: string; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onPress}
      disabled={disabled}
      className={cn(
        "pointer-events-auto flex h-11 items-center gap-2 rounded-full border border-dt-line bg-dt-raised px-4 text-[13px] font-medium text-dt-ink shadow-dt-float backdrop-blur-xl transition-[background-color,transform,opacity] duration-150 hover:bg-dt-surface active:scale-[0.97] disabled:opacity-40 sm:h-10",
        className,
      )}
    >
      {children}
    </button>
  );
}
