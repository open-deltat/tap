"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Box, List, Locate, Maximize, Undo2 } from "lucide-react";
import { cn } from "@open-deltat/shared/utils";
import { formatTime } from "@open-deltat/shared/time";
import { BookingConfirmedModal, type BookingResult } from "../../components/booking-confirmed-modal";
import { Connected, type FirstView } from "../../components/connected";
import { Island, StageTitle } from "../../components/stage";
import { PILL_ACTIVE, PILL_BASE, PILL_IDLE } from "../../lib/accent";
import { formatError } from "../../lib/format-error";
import { SEAT_TOTAL, SECTIONS, type Section } from "./bowl";
import { CameraControls, FloatingPill } from "./controls";
import { bookSeats, type OpenStadium, type Show } from "./read";
import type { Pointed, StadiumScene, ViewState } from "./scene/stadium-scene";
import { seatName } from "./seat-names";
import { openSeats, stillFree, type Selection } from "./seat-states";
import { SeatTray } from "./seat-tray";
import { loadScene, StadiumView } from "./stadium-view";
import { StandList } from "./stand-list";
import { MAX_SEATS, NAME, TIERS } from "./structure";
import { useStadium } from "./use-stadium";

/** What the camera buttons and the credits at the bottom take up, and some air above them. */
const BOTTOM = 112;

const link = "pointer-events-auto underline decoration-current/30 underline-offset-2 hover:text-dt-ink";

/** Both sources ask to be named where their data is shown. */
function Credits() {
  return (
    <p className="max-w-[22rem] text-balance text-center text-[11px] leading-snug text-dt-ink-3 sm:max-w-none">
      Blocks <a className={link} href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap contributors</a>. Building{" "}
      <a className={link} href="https://www.geodaten.bayern.de" target="_blank" rel="noreferrer">Bayerische Vermessungsverwaltung</a>,{" "}
      <a className={link} href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer">CC BY 4.0</a>, simplified. Not the arena&rsquo;s own ticket shop.
    </p>
  );
}

export default function StadiumExample({ first }: { first: FirstView<OpenStadium> }) {
  // Out here, so that the drawing's code is on its way while the seats still are.
  useEffect(() => void loadScene().catch(() => {}), []);
  return <Connected first={first}>{(view) => <Stadium first={view} />}</Connected>;
}

function Stadium({ first }: { first: OpenStadium }) {
  const { stands } = first;
  const { shows, show, seats, choose, refresh } = useStadium(first);
  const [chosen, setSelection] = useState<Selection | null>(null);
  const selection = useMemo(() => stillFree(chosen, seats), [chosen, seats]);
  const [result, setResult] = useState<BookingResult | null>(null);
  const [busy, startBooking] = useTransition();
  const [mode, setMode] = useState<"3d" | "list">("3d");
  const [can3d, setCan3d] = useState(true);
  const [scene, setScene] = useState<StadiumScene | null>(null);
  const [view, setView] = useState<ViewState>({ place: "whole", near: false, section: null });
  const [satOn, setSatOn] = useState<number | null>(null);

  const header = useRef<HTMLElement>(null);
  const [top, setTop] = useState(0);
  useEffect(() => {
    if (!header.current) return;
    const watch = new ResizeObserver(([entry]) => setTop(entry.borderBoxSize[0].blockSize));
    watch.observe(header.current);
    return () => watch.disconnect();
  }, []);
  const insets = useMemo(() => ({ top, bottom: BOTTOM }), [top]);

  const openIn = (section: Section) => {
    const taken = seats?.[section.index];
    return taken ? openSeats(section, taken) : 0;
  };
  const open = seats ? SECTIONS.reduce((n, s) => n + openIn(s), 0) : null;
  const picked = selection && selection.cells.size > 0 ? selection : null;

  function pickShow(next: Show) {
    if (next.start === show?.start) return;
    setSelection(null);
    choose(next);
  }

  const pick = useCallback(
    (section: Section, cell: number) => {
      const state = seats?.[section.index];
      if (!state || state.taken.includes(cell) || state.mine.includes(cell)) return;
      const before = selection?.section === section ? selection.cells : new Set<number>();
      if (before.has(cell)) return setSelection({ section, cells: new Set([...before].filter((c) => c !== cell)) });
      if (before.size >= MAX_SEATS) return void toast.info(`${MAX_SEATS} seats is the most in one booking.`);
      setSelection({ section, cells: new Set([...before, cell]) });
    },
    [seats, selection],
  );

  const onTap = (hit: Pointed) => {
    // A box is booked whole, so flying to it already means it; a stand still needs a seat.
    const isPicked = selection?.section === hit.section && selection.cells.size > 0;
    if (hit.section.isBox ? hit.near || !isPicked : hit.near && hit.cell !== null) pick(hit.section, hit.cell ?? 0);
  };

  function describe({ section, cell, near }: Pointed): string | null {
    const [stand, state] = [stands[section.index], seats?.[section.index]];
    if (!stand || !state) return null;
    const price = `$${TIERS[section.ring].price.toLocaleString("en-US")}`;
    if (section.isBox) return `${stand.name} · ${state.mine.length > 0 ? "Yours" : state.taken.length > 0 ? "Taken" : price}`;
    if (!near) return `${stand.name} · ${openIn(section).toLocaleString("en-US")} open · ${price}`;
    if (cell === null) return null;
    return `${seatName(section, cell)} · ${state.mine.includes(cell) ? "Yours" : state.taken.includes(cell) ? "Taken" : price}`;
  }

  function findOpenSeats() {
    const best = SECTIONS.reduce((a, b) => (openIn(b) > openIn(a) ? b : a));
    scene?.flyTo(best);
  }

  function fail() {
    setCan3d(false);
    setMode("list");
  }

  function book() {
    const stand = picked && stands[picked.section.index];
    if (!picked || !show || !stand) return;
    const { section, cells } = picked;
    const tier = TIERS[section.ring].name;
    startBooking(async () => {
      try {
        const sale = await bookSeats({ start: show.start, section: section.index, cells: [...cells] });
        if (sale.kind === "sold") {
          setResult({
            title: `${cells.size} ticket${cells.size > 1 ? "s" : ""} · ${stand.name}`,
            subtitle: `${tier} · ${formatTime(show.start)} – ${formatTime(show.end)}`,
            bookings: sale.bookings,
            resources: [{ id: stand.id, name: stand.name, capacity: section.capacity, bufferMinutes: 0 }],
          });
          setSelection(null);
        } else {
          const what = section.isBox || sale.seats.length === 0 ? stand.name : sale.seats.join(", ");
          toast.error(`Somebody was faster with ${what}. Nothing was booked.`);
        }
        await refresh();
      } catch (err) {
        toast.error(formatError(err instanceof Error ? err.message : String(err)));
      }
    });
  }

  const back = view.place === "seat" ? { label: "Back to the stand", icon: Undo2, go: () => scene?.standUp() } : { label: "Whole stadium", icon: Maximize, go: () => scene?.whole() };

  const away = mode === "3d" && view.place !== "whole";
  const inFront = !away || view.section === null ? null : SECTIONS[view.section];

  return (
    <div className="dt-canvas relative flex h-full flex-col overflow-hidden text-dt-ink">
      {mode === "3d" && can3d && (
        <StadiumView ref={setScene} stands={stands} seats={seats} selection={selection} insets={insets} onView={setView} onTap={onTap} describe={describe} onFail={fail} />
      )}

      {/* Inside the stadium the picture needs the whole page: the title makes way for the stand's name. */}
      <header ref={header} inert={away} className={cn("pointer-events-none relative z-10 shrink-0 px-5 pb-3 pt-[4.75rem] text-center transition-opacity duration-300 motion-reduce:transition-none xl:pt-8", away && "opacity-0")}>
        <StageTitle title={NAME} primitive={{ label: "Find open seats in a huge crowd", specId: "AVAIL-06" }} />
        <div className="mt-4 flex flex-wrap items-center justify-center gap-x-4 gap-y-2">
          <div role="group" aria-label="Kick-off" className="pointer-events-auto flex gap-1.5">
            {shows.map((s) => (
              <button key={s.start} type="button" aria-pressed={s.start === show?.start} onClick={() => pickShow(s)} className={cn(PILL_BASE, s.start === show?.start ? PILL_ACTIVE : PILL_IDLE)}>
                {formatTime(s.start)}
              </button>
            ))}
          </div>
          <p className="text-[13px] tabular-nums text-dt-ink-2">
            <span className="font-semibold text-dt-ink">{open === null ? "…" : open.toLocaleString("en-US")}</span> of {SEAT_TOTAL.toLocaleString("en-US")} open
          </p>
        </div>
      </header>

      {inFront && (
        <p className="dt-rise pointer-events-none absolute inset-x-0 top-[4.75rem] z-10 text-center xl:top-6">
          <span className="inline-flex h-10 items-center gap-2 rounded-full border border-dt-line bg-dt-surface px-4 text-[13px] tabular-nums text-dt-ink-2 shadow-dt-float backdrop-blur-xl">
            <span className="font-semibold text-dt-ink">
              {stands[inFront.index]?.name}
              {view.place === "seat" && satOn !== null && !inFront.isBox && ` · Seat ${seatName(inFront, satOn)}`}
            </span>
            {view.place === "seat" || inFront.isBox ? TIERS[inFront.ring].name : `${openIn(inFront).toLocaleString("en-US")} open`} · ${TIERS[inFront.ring].price.toLocaleString("en-US")}
          </span>
        </p>
      )}

      <div className="pointer-events-none absolute inset-x-0 top-4 z-10 flex justify-between px-4 sm:top-6 sm:px-6">
        {mode === "3d" ? (
          view.place === "whole" ? (
            <FloatingPill onPress={findOpenSeats} disabled={!open || !scene}>
              <Locate className="size-4 text-dt-accent" />
              Find open seats
            </FloatingPill>
          ) : (
            <FloatingPill onPress={back.go}>
              <back.icon className="size-4" />
              {back.label}
            </FloatingPill>
          )
        ) : (
          <span />
        )}
        {can3d && (
          <FloatingPill onPress={() => setMode(mode === "3d" ? "list" : "3d")}>
            {mode === "3d" ? <List className="size-4" /> : <Box className="size-4" />}
            {mode === "3d" ? "List" : "3D"}
          </FloatingPill>
        )}
      </div>

      {mode === "list" && (
        <div className="relative min-h-0 flex-1 overflow-auto overscroll-contain px-5 pb-32 pt-5 sm:px-8">
          <div className="mx-auto flex max-w-3xl flex-col gap-8">
            <StandList stands={stands} seats={seats} selection={selection} onPick={pick} />
            <Credits />
          </div>
        </div>
      )}

      <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 flex flex-col items-center gap-3 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        {mode === "3d" && <CameraControls scene={scene} view={view} />}
        {picked && (
          <Island>
            <SeatTray selection={picked} stand={stands[picked.section.index]?.name ?? ""} time={show ? formatTime(show.start) : ""} scene={mode === "3d" ? scene : null} seated={view.place === "seat"} busy={busy} onSit={(cell) => {
              setSatOn(cell);
              scene?.sit(picked.section, cell);
            }} onBook={book} />
          </Island>
        )}
        {mode === "3d" && !away && <Credits />}
      </div>

      <BookingConfirmedModal result={result} onClose={() => setResult(null)} />
    </div>
  );
}
