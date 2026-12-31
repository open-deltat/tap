"use client";

import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { cn } from "@open-deltat/shared/utils";
import { SECTIONS, type Section } from "./bowl";
import { seatRuns } from "./seat-names";
import { fillOf, openSeats, seatStates, type Selection, type StandSeats } from "./seat-states";
import type { Stand } from "./read";
import type { Pointed, StadiumScene, ViewState } from "./scene/stadium-scene";

export interface StadiumViewProps {
  stands: readonly (Stand | null)[];
  seats: readonly (StandSeats | null)[] | null;
  selection: Selection | null;
  /** Room at the top and bottom that the title and the buttons need. */
  insets: { top: number; bottom: number };
  onView(view: ViewState): void;
  onTap(hit: Pointed): void;
  describe(hit: Pointed): string | null;
  /** No WebGL here, or no longer. */
  onFail(): void;
  ref: Ref<StadiumScene | null>;
}

const themeNow = () => (document.documentElement.classList.contains("dark") ? "dark" : "light");

/** The stadium itself. Three.js is only asked for here, once the page around it can be read. */
export function StadiumView(props: StadiumViewProps) {
  const { stands, seats, selection, insets, ref } = props;
  const host = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const [scene, setScene] = useState<StadiumScene | null>(null);
  const [drawn, setDrawn] = useState(false);
  const latest = useRef(props);
  latest.current = props;
  useImperativeHandle<StadiumScene | null, StadiumScene | null>(ref, () => scene, [scene]);

  useEffect(() => {
    let made: StadiumScene | null = null;
    let left = false;
    const watchTheme = new MutationObserver(() => made?.setTheme(themeNow()));
    import("./scene/stadium-scene")
      .then(({ createStadium }) => {
        if (left || !host.current || !layer.current) return;
        const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        const events = {
          ready: () => setDrawn(true),
          view: (view: ViewState) => latest.current.onView(view),
          tap: (hit: Pointed) => latest.current.onTap(hit),
          describe: (hit: Pointed) => latest.current.describe(hit),
          lost: () => latest.current.onFail(),
        };
        made = createStadium(host.current, layer.current, events, still);
        made.setTheme(themeNow());
        watchTheme.observe(document.documentElement, { attributeFilter: ["class"] });
        setScene(made);
      })
      .catch(() => {
        if (!left) latest.current.onFail();
      });
    return () => {
      left = true;
      watchTheme.disconnect();
      made?.dispose();
    };
  }, []);

  useEffect(() => scene?.setFrame(insets), [scene, insets]);
  useEffect(() => scene?.setSeats(seats && seatStates(seats, selection)), [scene, seats, selection]);

  useEffect(() => {
    scene?.setLabels(
      SECTIONS.flatMap((section, i) => {
        const [stand, taken] = [stands[i], seats?.[i]];
        if (!stand) return [];
        const open = taken ? openSeats(section, taken) : section.capacity;
        const fill = fillOf(open, section.capacity);
        const note = fill === "plenty" ? null : fill === "full" ? (section.isBox ? "Taken" : "Full") : `${open.toLocaleString("en-US")} left`;
        return [{ section: i, name: stand.name, note, urgent: fill === "nearly full" }];
      }),
    );
  }, [scene, stands, seats]);

  useEffect(() => {
    // Every seat gets its light; neighbours share one name.
    const named = (section: Section, cells: Iterable<number>, text?: string) => {
      const names = new Map(seatRuns(section, cells).map((run) => [run.cell, text ?? run.text]));
      return [...cells].map((cell) => ({ section, cell, text: names.get(cell) ?? null }));
    };
    const own = (seats ?? []).flatMap((s, i) => (s ? named(SECTIONS[i], s.mine, "Yours") : []));
    const picked = selection ? named(selection.section, selection.cells, selection.section.isBox ? "Your box" : undefined) : [];
    scene?.setMine([...own, ...picked]);
  }, [scene, seats, selection]);

  return (
    <div className={cn("absolute inset-0 transition-opacity duration-700 ease-dt motion-reduce:transition-none", drawn ? "opacity-100" : "opacity-0")}>
      <div ref={host} className="absolute inset-0" />
      <div ref={layer} aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden" />
    </div>
  );
}
