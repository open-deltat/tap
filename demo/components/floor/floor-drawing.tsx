import { useId, type KeyboardEvent, type ReactNode, type SVGProps } from "react";
import type { FloorBox, FloorItem, FloorMark, FloorPlan } from "@open-deltat/examples/lib/floor-plan";
import { cn } from "@/lib/utils";

// How a floor plan looks: for people booking, for the owner's evening, and in the editor. One grid
// unit is one SVG unit, so a position on the plan is a position in the drawing.

/** Two seats never get closer than this, so that a press lands on the one meant (WCAG 2.5.8 asks for 24); a wide plan scrolls sideways instead. */
const CLOSEST_PX = 26;
const LARGEST_UNIT_PX = 44;

type Sized = Pick<FloorBox, "width" | "height">;
type Placed = Sized & Pick<FloorBox, "x" | "y" | "turn">;

/** Left free around what is drawn. */
const AIR = 0.5;

/** The part of the room that has something in it. An empty edge would only make the seats smaller. */
function used(things: readonly Placed[]) {
  const reach = things.map(({ x, y, width, height, turn }) => {
    const cos = Math.abs(Math.cos((turn * Math.PI) / 180));
    const sin = Math.abs(Math.sin((turn * Math.PI) / 180));
    const [across, down] = [(width * cos + height * sin) / 2, (width * sin + height * cos) / 2];
    const [middleX, middleY] = [x + width / 2, y + height / 2];
    return { left: middleX - across, right: middleX + across, top: middleY - down, bottom: middleY + down };
  });
  const x = Math.min(...reach.map((r) => r.left)) - AIR;
  const y = Math.min(...reach.map((r) => r.top)) - AIR;
  return { x, y, width: Math.max(...reach.map((r) => r.right)) + AIR - x, height: Math.max(...reach.map((r) => r.bottom)) + AIR - y };
}

/** The shortest way from the middle of one item to the middle of another. */
function closest(items: readonly Placed[]): number {
  const middles = items.map((i) => ({ x: i.x + i.width / 2, y: i.y + i.height / 2 }));
  return Math.min(4, ...middles.map((a, n) => middles.slice(n + 1).reduce((least, b) => Math.min(least, Math.hypot(a.x - b.x, a.y - b.y)), 4)));
}

interface SurfaceProps extends SVGProps<SVGSVGElement> {
  room: Sized;
  /** What is in it, which the drawing then fits. The editor leaves it out: a drawing that changed its size while a table is dragged would slip from under the pointer. */
  drawn?: Pick<FloorPlan, "items" | "marks">;
  label: string;
  children: ReactNode;
}

export function FloorSurface({ room, drawn, label, children, className, ...svg }: SurfaceProps) {
  const view = drawn ? used([...drawn.items, ...drawn.marks]) : { x: 0, y: 0, ...room };
  const apart = drawn ? closest(drawn.items) : 2;
  return (
    // A little padding, so the focus ring of a table at the wall is not cut off.
    <div className="dt-scroll-hint overflow-x-auto p-1">
      <svg
        viewBox={`${view.x} ${view.y} ${view.width} ${view.height}`}
        role="group"
        aria-label={label}
        style={{ minWidth: (view.width * CLOSEST_PX) / apart, maxWidth: view.width * LARGEST_UNIT_PX }}
        className={cn("mx-auto block w-full select-none", className)}
        {...svg}
      >
        {children}
      </svg>
    </div>
  );
}

export type ItemTone = "free" | "taken" | "picked" | "held" | "quiet";

// Free is outlined and coloured, taken is flat and grey, so the two differ without the colour too.
const TONES: Record<ItemTone, { shape: string; chair: string; text: string }> = {
  free: { shape: "fill-dt-accent-soft stroke-dt-accent", chair: "fill-dt-accent/45", text: "fill-dt-accent-ink" },
  taken: { shape: "fill-dt-taken stroke-none", chair: "fill-dt-taken", text: "fill-dt-ink-3" },
  picked: { shape: "fill-dt-accent-ink stroke-dt-accent-ink", chair: "fill-dt-accent-ink", text: "fill-dt-on-ink" },
  held: { shape: "fill-dt-held-soft stroke-dt-held", chair: "fill-dt-held/50", text: "fill-dt-held-ink" },
  quiet: { shape: "fill-dt-surface stroke-dt-ink-3", chair: "fill-dt-line-strong", text: "fill-dt-ink-2" },
};

const CHAIR = { deep: 0.4, wide: 0.9 };

/** One chair for each person, drawn inside the item's own ground so that neighbours never touch. */
function chairsOf({ shape, width, height, people }: Pick<FloorItem, "shape" | "width" | "height" | "people">) {
  if (Math.min(width, height) < 2 || people < 2) return [];
  if (shape === "round") {
    const wide = Math.min(CHAIR.wide, (Math.min(width, height) * Math.PI * 0.7) / people);
    return Array.from({ length: people }, (_, i) => ({ x: (width - wide) / 2, y: 0, width: wide, height: CHAIR.deep, turn: (360 / people) * i }));
  }
  // Along the two long sides, the odd one on the first.
  const [long, short] = [Math.max(width, height), Math.min(width, height)];
  return [Math.ceil(people / 2), Math.floor(people / 2)].flatMap((count, side) =>
    Array.from({ length: count }, (_, i) => {
      const wide = Math.min(CHAIR.wide, (long / count) * 0.8);
      const along = ((i + 0.5) * long) / count - wide / 2;
      const across = side === 0 ? 0 : short - CHAIR.deep;
      return width >= height
        ? { x: along, y: across, width: wide, height: CHAIR.deep, turn: 0 }
        : { x: across, y: along, width: CHAIR.deep, height: wide, turn: 0 };
    })
  );
}

/** How wide a letter is, as a share of the text size. */
const LETTER = 0.6;
const SMALLEST_LETTER = 0.34;

export function ItemShape({
  item,
  tone,
  note,
  ring = false,
  onPress,
  pressLabel,
  ...group
}: {
  item: Omit<FloorItem, "id">;
  tone: ItemTone;
  /** A second line under the name: who sits there. */
  note?: string | null;
  /** Picked out, for a link that names it or a selection. */
  ring?: boolean;
  /** Without it, the item is only drawn. */
  onPress?: () => void;
  pressLabel: string;
} & Omit<SVGProps<SVGGElement>, "onPress">) {
  const { x, y, width, height, turn, shape, name } = item;
  const look = TONES[tone];
  const chairs = chairsOf(item);
  const inset = chairs.length > 0 ? CHAIR.deep + 0.08 : 0.06;
  const inner = { width: width - 2 * inset, height: height - 2 * inset };
  // Written upright whatever the turn, so it has to fit the narrower side once turned.
  const room = turn % 180 === 0 ? inner.width : Math.min(inner.width, inner.height);
  const sizeFor = (text: string) => Math.min(1, inner.height * (note ? 0.3 : 0.46), (room * 0.92) / (Math.max(text.length, 2) * LETTER));
  // "Bar 10" does not fit on a stool. Its number does, and the bar is beside it.
  const shown = sizeFor(name) < SMALLEST_LETTER ? name.slice(name.lastIndexOf(" ") + 1) : name;
  const size = sizeFor(shown);
  const noteSize = Math.min(size * 0.85, 0.7);
  // Under the name a round table is already getting narrower.
  const noteRoom = Math.max(3, Math.floor((room * (shape === "round" ? 0.82 : 0.95)) / (noteSize * LETTER * 0.9)));
  const shownNote = [note, note?.split(" ")[0]].find((text) => text && text.length <= noteRoom) ?? `${note?.slice(0, noteRoom - 1)}…`;
  const middle = { x: x + width / 2, y: y + height / 2 };
  const outline = { strokeWidth: ring ? 0.16 : 0.07, className: cn(look.shape, ring && "stroke-dt-ink") };
  const press = onPress && {
    role: "button",
    tabIndex: 0,
    onClick: onPress,
    onKeyDown: (e: KeyboardEvent) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      onPress();
    },
  };
  return (
    <g
      data-item={name}
      aria-label={pressLabel}
      {...(press ?? { role: "img" })}
      {...group}
      className={cn("group outline-none", onPress && "cursor-pointer", group.className)}
    >
      <title>{pressLabel}</title>
      {/* The whole ground of the item takes the press, chairs and the gaps between them included. */}
      <g transform={`rotate(${turn} ${middle.x} ${middle.y}) translate(${x} ${y})`}>
        <rect width={width} height={height} fill="transparent" />
        {chairs.map(({ turn: around, ...chair }, i) => (
          <rect
            key={i}
            {...chair}
            rx={0.15}
            transform={around ? `rotate(${around} ${width / 2} ${height / 2})` : undefined}
            className={look.chair}
          />
        ))}
        {shape === "round" ? (
          <ellipse cx={width / 2} cy={height / 2} rx={inner.width / 2} ry={inner.height / 2} {...outline} />
        ) : (
          <rect x={inset} y={inset} {...inner} rx={Math.min(0.35, Math.min(inner.width, inner.height) * 0.22)} {...outline} />
        )}
        <rect
          x={0.03}
          y={0.03}
          width={width - 0.06}
          height={height - 0.06}
          rx={0.3}
          fill="none"
          strokeWidth={0.12}
          className="stroke-transparent group-focus-visible:stroke-dt-ink"
        />
      </g>
      <g textAnchor="middle" className={cn("pointer-events-none font-medium", look.text)}>
        {/* On a phone the second line would be too small to read, so the name takes the middle back. */}
        <text x={middle.x} y={middle.y + (note ? -size * 0.1 : size * 0.35)} fontSize={size} className={cn(note && "max-sm:translate-y-[0.45em]")}>
          {shown}
        </text>
        {note ? (
          <text x={middle.x} y={middle.y + size * 0.1 + noteSize} fontSize={noteSize} fontWeight={400} className="max-sm:hidden">
            {shownNote}
          </text>
        ) : null}
      </g>
    </g>
  );
}

/** The squares everything snaps to in the editor. */
export function Grid({ width, height }: { width: number; height: number }) {
  const id = useId();
  return (
    <>
      <pattern id={id} width={1} height={1} patternUnits="userSpaceOnUse">
        <path d="M 1 0 H 0 V 1" fill="none" strokeWidth={0.04} className="stroke-dt-line" />
      </pattern>
      <rect width={width} height={height} fill={`url(#${id})`} strokeWidth={0.08} className="stroke-dt-line-strong" />
    </>
  );
}

/** Drawn only: the stage, a wall, the name of a room. */
export function MarkShape({ mark, ring = false, ...group }: { mark: FloorMark; ring?: boolean } & SVGProps<SVGGElement>) {
  const { x, y, width, height, turn, shape, label } = mark;
  const middle = { x: x + width / 2, y: y + height / 2 };
  const [long, short] = [Math.max(width, height), Math.min(width, height)];
  const size = Math.min(1, short * 0.66, (long * 0.94) / (label.length * LETTER));
  const outline = { strokeWidth: ring ? 0.16 : 0, className: cn("fill-dt-sunken", ring && "stroke-dt-ink") };
  // Along the longer side: a narrow bar reads from bottom to top, never upside down.
  const reading = turn + (height > width ? -90 : 0);
  return (
    <g role="img" aria-label={label} {...group}>
      <g transform={`rotate(${turn} ${middle.x} ${middle.y})`}>
        {shape === "round" ? (
          <ellipse cx={middle.x} cy={middle.y} rx={width / 2} ry={height / 2} {...outline} />
        ) : (
          <rect x={x} y={y} width={width} height={height} rx={0.25} {...outline} />
        )}
      </g>
      <text
        x={middle.x}
        y={middle.y + size * 0.35}
        fontSize={size}
        textAnchor="middle"
        transform={reading % 360 === 0 ? undefined : `rotate(${reading > 90 && reading < 270 ? reading - 180 : reading} ${middle.x} ${middle.y})`}
        className="pointer-events-none fill-dt-ink-2"
      >
        {label}
      </text>
    </g>
  );
}
