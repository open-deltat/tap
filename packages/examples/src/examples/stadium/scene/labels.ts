import { SECTIONS, sectionCentre } from "../bowl";
import type { Vec3 } from "../pick";
import type { Orbit } from "../view";

// Names and numbers over the picture, as plain HTML so they are as sharp as the rest of the page.
// From afar only stands that are filling up say so; closer in every stand has its name.

export interface StandLabel {
  section: number;
  name: string;
  /** Said from any distance: "Full", "112 open". */
  note: string | null;
  /** The last seats of a stand are worth noticing; a full one is not. */
  urgent: boolean;
}

export interface Pin {
  at: Vec3;
  text: string;
}

export type Project = (at: Vec3) => { x: number; y: number } | null;

const TAG = "absolute left-0 top-0 whitespace-nowrap rounded-full leading-none tabular-nums will-change-transform";
const STAND = `${TAG} px-2 py-[3.5px] text-[11px] font-medium`;
/** A name alone is written on the stand, without a plate, so thirty of them stay quiet. */
const NAME = `${STAND} text-white [text-shadow:0_0_3px_rgb(0_0_0/0.8),0_1px_6px_rgb(0_0_0/0.5)]`;
const QUIET = `${STAND} bg-dt-surface/85 text-dt-ink`;
const LOUD = `${STAND} bg-dt-ink text-dt-on-ink`;
const PIN = `${TAG} bg-dt-ink px-2.5 py-1.5 text-[12px] font-semibold text-dt-on-ink shadow-dt-float`;
const HINT = `${TAG} border border-dt-line bg-dt-surface px-2.5 py-1.5 text-[12px] font-medium text-dt-ink shadow-dt-float`;
const GAP = 5;
const HIGH = 19;
/**
 * Pixels to a metre from which every stand has room for its name, and up to which it needs one. The
 * upper stands get theirs later, when the roof's ribs no longer cross it out.
 */
const NAMES = { from: 4.8, roofGone: 11, to: 26 };

interface Spot {
  x: number;
  y: number;
  w: number;
}

const touch = (a: Spot, b: Spot, high: number) => Math.abs(a.x - b.x) < (a.w + b.w) / 2 + GAP && Math.abs(a.y - b.y) < high + GAP;

const ANCHORS = SECTIONS.map((s) => {
  const { x, y, z, theta } = sectionCentre(s);
  // A box's name stands over it, clear of its window.
  return { at: { x, y: y + (s.isBox ? 7.4 : 0.8), z }, theta, ring: s.ring, isBox: s.isBox };
});
type Anchor = (typeof ANCHORS)[number];

/** The near side of the lower tiers is behind the stand above it, and its boxes face away sooner. */
function isBehind({ theta, ring, isBox }: Anchor, orbit: Orbit): boolean {
  const facing = Math.cos(orbit.azimuth - theta);
  if (isBox) return facing > -0.3 && orbit.elevation < 1.25;
  return ring !== 2 && facing > 0.35 && orbit.elevation < 0.95;
}

export function createLabels(layer: HTMLElement) {
  const tag = (className: string) => {
    const el = document.createElement("span");
    el.className = className;
    el.hidden = true;
    layer.append(el);
    return el;
  };
  const stands = SECTIONS.map((_, i) => ({ el: tag(NAME), anchor: ANCHORS[i], label: null as StandLabel | null, text: "", width: 0 }));
  // What says something goes first where there is not room for all.
  const order = [...stands];
  const weight = (l: StandLabel | null) => (l?.urgent ? 2 : l?.note ? 1 : 0);
  const pins: { el: HTMLElement; at: Vec3 }[] = [];
  const hint = tag(HINT);
  let pointed: Spot | null = null;
  let shown: { el: HTMLElement; spot: Spot }[] = [];

  /** Names under what the mouse is told would only be half covered by it. */
  const makeRoom = () => {
    for (const { el, spot } of shown) el.style.opacity = pointed && touch(spot, pointed, 30) ? "0" : "";
  };

  return {
    /** What is under the mouse, said next to it. */
    setHint(text: string | null, x = 0, y = 0) {
      hint.hidden = text === null;
      if (text !== null) {
        if (hint.textContent !== text) hint.textContent = text;
        hint.style.transform = `translate(${x}px, ${y}px) translate(-50%, -170%)`;
      }
      pointed = text === null ? null : { x, y: y - 32, w: hint.offsetWidth };
      makeRoom();
    },
    setStands(labels: readonly StandLabel[]) {
      for (const label of labels) {
        stands[label.section].label = label;
        // Club seats are striped by their headrests, and boxes are lit: a bare name is lost on both.
        const { ring, isBox } = SECTIONS[label.section];
        stands[label.section].el.className = label.urgent ? LOUD : label.note || ring === 1 || isBox ? QUIET : NAME;
      }
      order.sort((a, b) => weight(b.label) - weight(a.label));
    },
    setPins(next: readonly Pin[]) {
      for (const p of pins.splice(0)) p.el.remove();
      for (const pin of next) {
        const el = tag(PIN);
        el.textContent = pin.text;
        pins.push({ el, at: pin.at });
      }
    },
    /** `metre` is how many pixels a metre is at the point the view turns around. */
    place(project: Project, orbit: Orbit | null, metre: number, width: number) {
      for (const p of pins) {
        const at = orbit && project(p.at);
        p.el.hidden = !at;
        if (at) p.el.style.transform = `translate(${at.x.toFixed(1)}px, ${at.y.toFixed(1)}px) translate(-50%, -135%)`;
      }
      const named = metre > NAMES.from;
      shown = [];
      for (const s of order) {
        const { label, anchor, el } = s;
        // "Taken" alone would not say what is.
        const underRoof = anchor.ring === 2 && metre < NAMES.roofGone && !label?.note;
        const name = (named && !underRoof) || (anchor.isBox && label?.note) ? label?.name : null;
        const text = [name, label?.note].filter(Boolean).join(" · ");
        const at = text && orbit && metre < NAMES.to && !isBehind(anchor, orbit) ? project(anchor.at) : null;
        el.hidden = !at;
        if (!at) continue;
        if (s.text !== text) {
          el.textContent = s.text = text;
          s.width = el.offsetWidth;
        }
        const spot = { ...at, w: s.width };
        // Half a name at the edge says nothing.
        const cut = at.x - s.width / 2 < GAP || at.x + s.width / 2 > width - GAP;
        el.hidden = cut || shown.some((t) => touch(t.spot, spot, HIGH));
        if (el.hidden) continue;
        shown.push({ el, spot });
        el.style.transform = `translate(${at.x.toFixed(1)}px, ${at.y.toFixed(1)}px) translate(-50%, -50%)`;
      }
      makeRoom();
    },
  };
}
