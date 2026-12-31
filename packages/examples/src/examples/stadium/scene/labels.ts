import { SECTIONS, sectionCentre } from "../bowl";
import type { Vec3 } from "../pick";
import type { Orbit } from "../view";

// Names and numbers over the picture, as plain HTML so they are as sharp as the rest of the page.
// From afar only stands that are filling up say so; closer in every stand has its name.

export interface StandLabel {
  section: number;
  name: string;
  /** Said from any distance: "Full", "112 left". */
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
const QUIET = `${STAND} bg-dt-surface/85 text-dt-ink`;
const LOUD = `${STAND} bg-dt-ink text-dt-on-ink`;
const PIN = `${TAG} bg-dt-ink px-2.5 py-1.5 text-[12px] font-semibold text-dt-on-ink shadow-dt-float`;
const HINT = `${TAG} border border-dt-line bg-dt-surface px-2.5 py-1.5 text-[12px] font-medium text-dt-ink shadow-dt-float`;
const GAP = 5;
/** Pixels to a metre from which every stand has room for its name, and up to which it needs one. */
const NAMES = { from: 5.2, to: 26 };

const ANCHORS = SECTIONS.map((s) => {
  const { x, y, z, theta } = sectionCentre(s);
  return { at: { x, y: y + (s.isBox ? 3.6 : 0.8), z }, theta, ring: s.ring };
});

export function createLabels(layer: HTMLElement) {
  const tag = (className: string) => {
    const el = document.createElement("span");
    el.className = className;
    el.hidden = true;
    layer.append(el);
    return el;
  };
  const stands = SECTIONS.map((_, i) => ({ el: tag(QUIET), anchor: ANCHORS[i], label: null as StandLabel | null, text: "", width: 0 }));
  // What says something goes first where there is not room for all.
  const order = [...stands];
  const weight = (l: StandLabel | null) => (l?.urgent ? 2 : l?.note ? 1 : 0);
  const pins: { el: HTMLElement; at: Vec3 }[] = [];
  const hint = tag(HINT);

  return {
    /** What is under the mouse, said next to it. */
    setHint(text: string | null, x = 0, y = 0) {
      hint.hidden = text === null;
      if (text === null) return;
      if (hint.textContent !== text) hint.textContent = text;
      hint.style.transform = `translate(${x}px, ${y}px) translate(-50%, -170%)`;
    },
    setStands(labels: readonly StandLabel[]) {
      for (const label of labels) {
        stands[label.section].label = label;
        stands[label.section].el.className = label.urgent ? LOUD : QUIET;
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
    place(project: Project, orbit: Orbit | null, metre: number) {
      for (const p of pins) {
        const at = orbit && project(p.at);
        p.el.hidden = !at;
        if (at) p.el.style.transform = `translate(${at.x.toFixed(1)}px, ${at.y.toFixed(1)}px) translate(-50%, -135%)`;
      }
      const named = metre > NAMES.from;
      const used: { x: number; y: number; w: number }[] = [];
      for (const s of order) {
        const { label, anchor, el } = s;
        const text = named ? [label?.name, label?.note].filter(Boolean).join(" · ") : (label?.note ?? "");
        // The near side of the lower tiers is hidden behind the stand above it.
        const behind = orbit !== null && anchor.ring !== 2 && Math.cos(orbit.azimuth - anchor.theta) > 0.35 && orbit.elevation < 0.95;
        const at = text && orbit && metre < NAMES.to && !behind ? project(anchor.at) : null;
        el.hidden = !at;
        if (!at) continue;
        if (s.text !== text) {
          el.textContent = s.text = text;
          s.width = el.offsetWidth;
        }
        el.hidden = used.some((t) => Math.abs(t.x - at.x) < (t.w + s.width) / 2 + GAP && Math.abs(t.y - at.y) < 19 + GAP);
        if (el.hidden) continue;
        used.push({ ...at, w: s.width });
        el.style.transform = `translate(${at.x.toFixed(1)}px, ${at.y.toFixed(1)}px) translate(-50%, -50%)`;
      }
    },
  };
}
