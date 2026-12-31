"use client";

import { useEffect, useId, useMemo, useRef, useState, useTransition, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Check, Copy, Loader2, Plus, RotateCw, Trash2, Undo2 } from "lucide-react";
import { removeFloorPlan, saveFloorPlan } from "@open-deltat/examples/actions/my-bookables";
import { Button } from "@open-deltat/examples/components/ui/button";
import { Input } from "@open-deltat/examples/components/ui/input";
import { Label } from "@open-deltat/examples/components/ui/label";
import {
  FLOOR_SHAPES,
  MAX_FLOOR_SIDE,
  MAX_ITEM_NAME_LENGTH,
  MAX_ITEM_PEOPLE,
  TURN_STEP,
  checkFloorPlan,
  type FloorPlan,
} from "@open-deltat/examples/lib/floor-plan";
import { AskFirst } from "@/components/dashboard/ask-first";
import { cn } from "@/lib/utils";
import {
  THINGS,
  addLabel,
  addRow,
  addThing,
  draftOf,
  duplicate,
  inputOf,
  itemsOf,
  misplaced,
  move,
  patch,
  remove,
  resize,
  resizeRoom,
  turn,
  type Draft,
  type DraftItem,
  type Drawn,
} from "./draft";
import { FloorSurface, Grid, ItemShape, MarkShape } from "./floor-drawing";
import { BookedBefore, FloorStart } from "./floor-start";
import { PeopleStepper } from "./people-stepper";
import { seatEach, type Seating } from "./seats";

const NONE: ReadonlySet<string> = new Set();
const HISTORY = 100;
/** One press of Turn, in the plan's own steps: two presses put a table the other way round. */
const EIGHTH = 45 / TURN_STEP;

/** What the pointer is doing between down and up. Each step is worked out from the draft it began with. */
type Gesture = { from: Draft; x: number; y: number; changed?: boolean } & (
  | { kind: "move"; keys: ReadonlySet<string>; pressed: string }
  | { kind: "resize"; key: string; width: number; height: number }
  | { kind: "select" }
);

interface EditorProps {
  calendarId: string;
  floor: FloorPlan | null;
  /** How many bookings the calendar takes at the same time without a plan. */
  places: number;
  /** Bookings still to come on the calendar itself, from before there was a plan. */
  booked: number;
  /** The calendar's own price, which a table without one costs. */
  priceLabel: string;
  currency: string;
  /** Where an assistant connects, or null where sign-in is not set up. */
  mcpUrl: string | null;
}

/** The tab where an owner draws the room: from a start to pick from, then the drawing itself. */
export function FloorEditor(props: EditorProps) {
  const [start, setStart] = useState<Draft | null>(() => (props.floor ? draftOf(props.floor) : null));
  if (!start) return <FloorStart places={props.places} booked={props.booked} mcpUrl={props.mcpUrl} onStart={setStart} />;
  return <Drawing {...props} start={start} onGone={() => setStart(null)} />;
}

function Drawing({ calendarId, floor, booked, priceLabel, currency, start, onGone }: EditorProps & { start: Draft; onGone: () => void }) {
  const router = useRouter();
  const [draft, setDraft] = useState(start);
  const [past, setPast] = useState<readonly Draft[]>([]);
  const [saved, setSaved] = useState<Draft | null>(floor ? start : null);
  const [revision, setRevision] = useState(floor?.revision ?? 0);
  const [selected, setSelected] = useState<ReadonlySet<string>>(NONE);
  const [box, setBox] = useState<{ x: number; y: number; width: number; height: number } | null>(null);
  const [rowOf, setRowOf] = useState(10);
  const [error, setError] = useState<string | null>(null);
  /** What the last change of people did to the drawing beyond the chairs. */
  const [note, setNote] = useState<Seating["note"]>(null);
  /** While a finger or the mouse is down on the drawing. */
  const [pressing, setPressing] = useState(false);
  const [saving, startSaving] = useTransition();
  const svg = useRef<SVGSVGElement>(null);
  const gesture = useRef<Gesture | null>(null);
  /** Typing in one field is one step to undo, not one for each letter. */
  const lastField = useRef<string | null>(null);

  const wrong = useMemo(() => misplaced(draft), [draft]);
  const items = itemsOf(draft);
  const chosen = draft.things.filter((t) => selected.has(t.key));
  const [only] = chosen.length === 1 ? chosen : [];
  const dirty = draft !== saved;

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  /** Once saving was refused, the reason stays until it is gone. Before that, the colours are enough. */
  const recheck = (next: Draft) =>
    setError((shown) => {
      if (shown === null) return null;
      const checked = checkFloorPlan(inputOf(next, revision));
      return checked.ok ? null : checked.error;
    });
  const remember = (before: Draft) => setPast((p) => [...p.slice(1 - HISTORY), before]);
  const edit = (next: Draft, field: string | null = null) => {
    if (next === draft) return;
    if (field === null || field !== lastField.current) remember(draft);
    lastField.current = field;
    setNote(null);
    recheck(next);
    setDraft(next);
  };
  const seatThem = (them: readonly DraftItem[], people: (item: DraftItem) => number, field: string | null = null) => {
    const seated = seatEach(draft, them, people);
    edit(seated.draft, field);
    setNote(seated.note);
  };
  const undo = () => {
    const before = past.at(-1);
    if (!before) return;
    lastField.current = null;
    setNote(null);
    setPast(past.slice(0, -1));
    setDraft(before);
    recheck(before);
  };
  const add = (added: { draft: Draft; keys: ReadonlySet<string> }) => {
    edit(added.draft);
    setSelected(added.keys);
  };
  const removeSelected = () => {
    edit(remove(draft, selected));
    setSelected(NONE);
  };

  const save = () => {
    const input = inputOf(draft, revision);
    const checked = checkFloorPlan(input);
    if (!checked.ok) {
      setError(checked.error);
      // One of them, the one moved last if it can be told: two that overlap would move together and never part.
      const [one] = [...[...selected].filter((key) => wrong.has(key)), ...wrong];
      if (one !== undefined) setSelected(new Set([one]));
      return;
    }
    setError(null);
    const keys = items.map((i) => i.key);
    startSaving(async () => {
      const result = await saveFloorPlan(calendarId, input).catch(() => ({ ok: false, error: "No answer, so the plan may not be saved. Try again." }) as const);
      if (!result.ok) return setError(result.error);
      const stored = result.value.floor;
      // New tables have got their ids. What was drawn while this was on its way stays, and is not saved yet.
      const ids = new Map(keys.map((key, i) => [key, stored?.items[i]?.id]));
      const withIds = (d: Draft): Draft => ({ ...d, things: d.things.map((t) => (t.kind === "item" && ids.has(t.key) ? { ...t, id: ids.get(t.key) } : t)) });
      const sent = withIds(draft);
      setSaved(sent);
      setDraft((current) => (current === draft ? sent : withIds(current)));
      // A drag that began meanwhile goes on from its own start, which needs the ids as well.
      const g = gesture.current;
      if (g) g.from = g.from === draft ? sent : withIds(g.from);
      setPast([]);
      setRevision(stored?.revision ?? 0);
      router.refresh();
    });
  };

  const takeAway = async () => {
    const result = await removeFloorPlan(calendarId, revision);
    if (!result.ok) return result;
    router.refresh();
    onGone();
    return result;
  };

  const pointAt = (e: PointerEvent) => {
    const area = svg.current?.getBoundingClientRect();
    if (!area) return { x: 0, y: 0 };
    return { x: ((e.clientX - area.left) / area.width) * draft.width, y: ((e.clientY - area.top) / area.height) * draft.height };
  };
  const begin = (e: PointerEvent, next: Gesture) => {
    gesture.current = next;
    setPressing(true);
    svg.current?.setPointerCapture(e.pointerId);
  };
  const pressThing = (e: PointerEvent, thing: Drawn) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    if (e.shiftKey) {
      const next = new Set(selected);
      if (!next.delete(thing.key)) next.add(thing.key);
      setSelected(next);
      return;
    }
    const keys = selected.has(thing.key) ? selected : new Set([thing.key]);
    setSelected(keys);
    begin(e, { kind: "move", from: draft, keys, pressed: thing.key, ...pointAt(e) });
  };
  const pressRoom = (e: PointerEvent) => {
    if (e.button !== 0) return;
    setSelected(NONE);
    // A finger on the empty floor scrolls. A mouse draws a box around what it wants.
    if (e.pointerType === "mouse") begin(e, { kind: "select", from: draft, ...pointAt(e) });
  };
  const drag = (e: PointerEvent) => {
    const g = gesture.current;
    if (!g) return;
    const point = pointAt(e);
    const [dx, dy] = [Math.round(point.x - g.x), Math.round(point.y - g.y)];
    switch (g.kind) {
      case "move":
      case "resize":
        // Back where it began is no change, and nothing to undo.
        g.changed = dx !== 0 || dy !== 0;
        if (!g.changed) return setDraft(g.from);
        return setDraft(g.kind === "move" ? move(g.from, g.keys, dx, dy) : resize(g.from, g.key, g.width + dx, g.height + dy));
      case "select": {
        const area = { x: Math.min(point.x, g.x), y: Math.min(point.y, g.y), width: Math.abs(point.x - g.x), height: Math.abs(point.y - g.y) };
        setBox(area);
        setSelected(
          new Set(
            draft.things
              .filter((t) => t.x < area.x + area.width && t.x + t.width > area.x && t.y < area.y + area.height && t.y + t.height > area.y)
              .map((t) => t.key)
          )
        );
      }
    }
  };
  const drop = () => {
    const g = gesture.current;
    gesture.current = null;
    setBox(null);
    setPressing(false);
    if (!g || g.kind === "select") return;
    if (g.changed) {
      lastField.current = null;
      setNote(null);
      recheck(draft);
      remember(g.from);
    } else if (g.kind === "move") setSelected(new Set([g.pressed]));
  };

  const ARROWS: Record<string, readonly [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  /** Without Shift the plus key is "=" on many keyboards. */
  const PEOPLE: Record<string, number> = { "+": 1, "=": 1, "-": -1 };
  const onKey = (e: KeyboardEvent) => {
    const command = e.metaKey || e.ctrlKey;
    const step = ARROWS[e.key];
    const more = PEOPLE[e.key];
    if (command && e.key === "z") undo();
    else if (command && e.key === "a") setSelected(new Set(draft.things.map((t) => t.key)));
    else if (selected.size === 0) return;
    else if (command && e.key === "d") add(duplicate(draft, selected));
    else if (step && !command) edit(move(draft, selected, ...step), "arrows");
    // With Command they are the browser's own zoom.
    else if (more && !command) seatThem(items.filter((i) => selected.has(i.key)), (i) => i.people + more);
    else if (e.key === "Delete" || e.key === "Backspace") removeSelected();
    else if (e.key === "Escape") setSelected(NONE);
    else return;
    e.preventDefault();
  };

  const thingProps = (thing: Drawn) => ({
    role: "button",
    tabIndex: 0,
    "aria-pressed": selected.has(thing.key),
    className: "cursor-grab active:cursor-grabbing",
    style: { touchAction: "none" },
    onPointerDown: (e: PointerEvent) => pressThing(e, thing),
    onKeyDown: (e: KeyboardEvent) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      setSelected(new Set([thing.key]));
    },
  });

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        {Object.entries(THINGS).map(([label, thing]) => (
          <Tool key={label} onClick={() => add(addThing(draft, thing))}>
            {label}
          </Tool>
        ))}
        <Tool onClick={() => add(addLabel(draft))}>Label</Tool>
        <span className="flex items-center gap-1">
          <Tool onClick={() => add(addRow(draft, rowOf))}>Row of seats</Tool>
          <NumberBox label="Seats in a row" value={rowOf} min={1} max={50} onChange={setRowOf} className="w-16" />
        </span>
        <span className="ml-auto flex items-center gap-2">
          <Button variant="ghost" className="h-11 sm:h-9" onClick={undo} disabled={past.length === 0}>
            <Undo2 /> Undo
          </Button>
          <Button className="h-11 sm:h-9" onClick={save} disabled={saving || !dirty}>
            {saving ? <Loader2 className="animate-spin" /> : dirty ? null : <Check />}
            {dirty ? "Save plan" : "Saved"}
          </Button>
        </span>
      </div>
      {error ? (
        <p role="alert" className="rounded-lg bg-dt-held-soft px-3 py-2 text-sm text-dt-held-ink">
          {error}
        </p>
      ) : null}
      {saved ? null : <BookedBefore count={booked} />}

      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1fr)_16rem] lg:items-start">
        <div className="rounded-2xl border border-dt-line bg-dt-surface p-3 sm:p-5" onKeyDown={onKey}>
          <FloorSurface
            ref={svg}
            room={draft}
            label="The room. Move with the arrow keys, more or fewer people with plus and minus, remove with Delete."
            over={
              // It scrolls itself into view, which would drag the table along under a finger that is still down.
              only?.kind === "item" && !pressing ? (
                <PeopleStepper key={only.key} room={draft} item={only} onStep={(by) => seatThem([only], (i) => i.people + by)} />
              ) : null
            }
            onPointerDown={pressRoom}
            onPointerMove={drag}
            onPointerUp={drop}
            onPointerCancel={drop}
          >
            <Grid width={draft.width} height={draft.height} />
            {draft.things.map((t) =>
              t.kind === "mark" ? (
                <MarkShape key={t.key} mark={t} ring={selected.has(t.key)} {...thingProps(t)} />
              ) : (
                <ItemShape
                  key={t.key}
                  item={t}
                  tone={wrong.has(t.key) ? "held" : "free"}
                  ring={selected.has(t.key)}
                  pressLabel={wrong.has(t.key) ? `${t.name}, overlaps or stands outside` : t.name}
                  {...thingProps(t)}
                />
              )
            )}
            {only && only.turn === 0 ? (
              <rect
                x={only.x + only.width - 0.35}
                y={only.y + only.height - 0.35}
                width={0.7}
                height={0.7}
                rx={0.15}
                strokeWidth={0.12}
                style={{ touchAction: "none" }}
                className="cursor-nwse-resize fill-dt-surface stroke-dt-ink"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  begin(e, { kind: "resize", from: draft, key: only.key, width: only.width, height: only.height, ...pointAt(e) });
                }}
              />
            ) : null}
            {box ? <rect {...box} strokeWidth={0.06} className="pointer-events-none fill-dt-ink/5 stroke-dt-ink" /> : null}
          </FloorSurface>
          {/* Its line is kept free, so that the drawing does not jump when something is said. */}
          <p role="status" className={cn("mt-2 min-h-5 px-1 text-sm text-pretty", note?.fits === false ? "text-dt-held-ink" : "text-dt-ink-2")}>
            {note?.text}
          </p>
        </div>

        <div className="flex flex-col gap-4">
          {chosen.length === 0 ? (
            <>
              <Room draft={draft} edit={edit} />
              {saved ? (
                <AskFirst
                  label="Remove plan"
                  question="Remove the plan for good? People then book the whole calendar again, not one part of it."
                  yes="Yes, remove it"
                  run={takeAway}
                />
              ) : (
                <Button variant="outline" size="sm" className="self-start max-sm:h-11" onClick={onGone}>
                  Start again
                </Button>
              )}
            </>
          ) : (
            <Selected
              // Fields start over for another selection.
              key={[...selected].join()}
              draft={draft}
              chosen={chosen}
              edit={edit}
              onPeople={(people) => seatThem(items.filter((i) => selected.has(i.key)), () => people, "people")}
              priceLabel={priceLabel}
              currency={currency}
            />
          )}
          {chosen.length === 0 ? null : (
            <div className="grid grid-cols-3 gap-2">
              <Button variant="outline" className="h-11 sm:h-9" onClick={() => edit(turn(draft, selected, EIGHTH))} aria-label="Turn by 45 degrees">
                <RotateCw /> Turn
              </Button>
              <Button variant="outline" className="h-11 sm:h-9" onClick={() => add(duplicate(draft, selected))}>
                <Copy /> Copy
              </Button>
              <Button variant="outline" className="h-11 sm:h-9" onClick={removeSelected}>
                <Trash2 /> Delete
              </Button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

type Edit = (next: Draft, field?: string) => void;

/** null is no price of its own, undefined is not a price. */
function centsOf(text: string): number | null | undefined {
  if (text.trim() === "") return null;
  const value = Number(text.trim().replace(",", "."));
  return Number.isFinite(value) && value >= 0 ? Math.round(value * 100) : undefined;
}

function Room({ draft, edit }: { draft: Draft; edit: Edit }) {
  const items = itemsOf(draft);
  const people = items.reduce((sum, i) => sum + i.people, 0);
  return (
    <>
      <p className="text-lg font-semibold tracking-tight tabular-nums text-dt-ink">
        {items.length === 0 ? "Nothing to book yet" : `${items.length} to book${people > items.length ? `, for ${people} people` : ""}`}
      </p>
      <div className="grid grid-cols-2 gap-3">
        <NumberField label="Squares across" value={draft.width} min={4} max={MAX_FLOOR_SIDE} onChange={(width) => edit(resizeRoom(draft, { width }), "room")} />
        <NumberField label="Squares down" value={draft.height} min={4} max={MAX_FLOOR_SIDE} onChange={(height) => edit(resizeRoom(draft, { height }), "room")} />
      </div>
    </>
  );
}

/** Fields for one thing, or the ones that make sense for several at once: a whole row gets one price. */
function Selected({ draft, chosen, edit, onPeople, priceLabel, currency }: { draft: Draft; chosen: readonly Drawn[]; edit: Edit; onPeople: (people: number) => void; priceLabel: string; currency: string }) {
  const nameId = useId();
  const priceId = useId();
  const [only] = chosen.length === 1 ? chosen : [];
  const items = chosen.flatMap((t) => (t.kind === "item" ? [t] : []));
  const [first] = items;
  const same = items.every((i) => i.priceCents === first?.priceCents);
  const priceCents = same ? (first?.priceCents ?? null) : null;
  /** As it was typed, "12." included, for as long as the plan says the same. After Undo it does not. */
  const [typed, setTyped] = useState("");
  const typedCents = centsOf(typed);
  const price = typedCents === undefined || (same && typedCents === priceCents) ? typed : priceCents === null ? "" : String(priceCents / 100);

  const all = (change: Parameters<typeof patch>[2], field: string) => edit(items.reduce((d, i) => patch(d, i.key, change), draft), field);
  const typePrice = (text: string) => {
    setTyped(text);
    const cents = centsOf(text);
    if (cents !== undefined) all({ priceCents: cents }, "price");
  };

  return (
    <>
      {only ? (
        <Field label={only.kind === "item" ? "Name" : "Text"} htmlFor={nameId}>
          <Input
            id={nameId}
            className="h-11 sm:h-9"
            value={only.kind === "item" ? only.name : only.label}
            maxLength={only.kind === "item" ? MAX_ITEM_NAME_LENGTH : 40}
            onChange={(e) => edit(patch(draft, only.key, only.kind === "item" ? { name: e.target.value } : { label: e.target.value }), "name")}
          />
        </Field>
      ) : (
        <p className="text-lg font-semibold tracking-tight tabular-nums text-dt-ink">{chosen.length} selected</p>
      )}
      {first ? (
        <div className="grid grid-cols-2 gap-3">
          <NumberField label="People" value={first.people} min={1} max={MAX_ITEM_PEOPLE} onChange={onPeople} />
          <Field label={`Price (${currency})`} htmlFor={priceId}>
            <Input id={priceId} className="h-11 sm:h-9" inputMode="decimal" placeholder={same ? priceLabel : "Different"} value={price} onChange={(e) => typePrice(e.target.value)} />
          </Field>
        </div>
      ) : null}
      {only ? (
        <>
          <div className="grid grid-cols-2 gap-3">
            <NumberField label="Squares across" value={only.width} min={1} max={MAX_FLOOR_SIDE} onChange={(width) => edit(resize(draft, only.key, width, only.height), "size")} />
            <NumberField label="Squares down" value={only.height} min={1} max={MAX_FLOOR_SIDE} onChange={(height) => edit(resize(draft, only.key, only.width, height), "size")} />
          </div>
          <div role="group" aria-label="Shape" className="grid grid-cols-2 gap-1 rounded-md bg-dt-sunken p-1">
            {FLOOR_SHAPES.map((shape) => (
              <button
                key={shape}
                type="button"
                aria-pressed={only.shape === shape}
                onClick={() => edit(patch(draft, only.key, { shape }))}
                className={cn(
                  "h-10 rounded text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:h-7",
                  only.shape === shape ? "bg-dt-surface font-medium text-dt-ink shadow-sm" : "text-dt-ink-2"
                )}
              >
                {shape === "rect" ? "Square" : "Round"}
              </button>
            ))}
          </div>
        </>
      ) : null}
    </>
  );
}

const Tool = ({ onClick, children }: { onClick: () => void; children: ReactNode }) => (
  <Button variant="outline" className="h-11 sm:h-9" onClick={onClick}>
    <Plus /> {children}
  </Button>
);

const Field = ({ label, htmlFor, children }: { label: string; htmlFor: string; children: ReactNode }) => (
  <div className="flex min-w-0 flex-col gap-1.5">
    <Label htmlFor={htmlFor}>{label}</Label>
    {children}
  </div>
);

interface NumberProps {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
}

/** Takes a whole number while it is typed. What is not one yet stays in the field and changes nothing. */
function NumberBox({ label, value, min, max, onChange, className, id }: NumberProps & { className?: string; id?: string }) {
  const [typed, setTyped] = useState<string | null>(null);
  return (
    <Input
      id={id}
      aria-label={id ? undefined : label}
      type="number"
      inputMode="numeric"
      min={min}
      max={max}
      value={typed ?? value}
      className={cn("h-11 tabular-nums sm:h-9", className)}
      onChange={(e) => {
        setTyped(e.target.value);
        const number = Number(e.target.value);
        if (Number.isInteger(number) && number >= min && number <= max) onChange(number);
      }}
      onBlur={() => setTyped(null)}
    />
  );
}

function NumberField(props: NumberProps) {
  const id = useId();
  return (
    <Field label={props.label} htmlFor={id}>
      <NumberBox {...props} id={id} />
    </Field>
  );
}
