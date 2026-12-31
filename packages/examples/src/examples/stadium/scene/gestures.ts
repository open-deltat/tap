// Mouse, trackpad and fingers as a handful of wishes. One finger or the left button drags; two
// fingers, the right button or Shift do the other kind of drag; pinching and the wheel zoom.

export interface Wishes {
  drag(dx: number, dy: number, other: boolean): void;
  /** The drag ended with this speed, in pixels a second. */
  release(vx: number, vy: number, other: boolean): void;
  zoom(factor: number, x: number, y: number): void;
  tap(x: number, y: number): void;
  hover(at: { x: number; y: number } | null): void;
}

const SLOP = 6;

interface Spot {
  x: number;
  y: number;
}

export function listen(el: HTMLElement, wishes: Wishes): () => void {
  const fingers = new Map<number, Spot>();
  const press = { x: 0, y: 0, moved: false, other: false };
  const speed = { x: 0, y: 0, at: 0 };
  const stop = new AbortController();
  const on = <K extends keyof HTMLElementEventMap>(type: K, handler: (e: HTMLElementEventMap[K]) => void) =>
    el.addEventListener(type, handler, { signal: stop.signal, passive: false });

  const spot = (e: MouseEvent): Spot => {
    const r = el.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const spread = () => {
    const [a, b] = [...fingers.values()];
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, gap: Math.hypot(a.x - b.x, a.y - b.y) };
  };

  on("pointerdown", (e) => {
    if (e.button > 2) return;
    el.setPointerCapture(e.pointerId);
    const at = spot(e);
    fingers.set(e.pointerId, at);
    wishes.hover(null);
    if (fingers.size === 1) Object.assign(press, at, { moved: false, other: e.button === 2 || e.shiftKey });
    else press.moved = true;
  });

  on("pointermove", (e) => {
    const last = fingers.get(e.pointerId);
    const at = spot(e);
    if (!last) {
      if (e.pointerType === "mouse") wishes.hover(at);
      return;
    }
    if (fingers.size === 1) {
      if (!press.moved && Math.hypot(at.x - press.x, at.y - press.y) < SLOP) return;
      press.moved = true;
      const seconds = Math.max(0.004, (e.timeStamp - speed.at) / 1000);
      Object.assign(speed, { x: (at.x - last.x) / seconds, y: (at.y - last.y) / seconds, at: e.timeStamp });
      wishes.drag(at.x - last.x, at.y - last.y, press.other);
      fingers.set(e.pointerId, at);
      return;
    }
    const before = spread();
    fingers.set(e.pointerId, at);
    const after = spread();
    if (before.gap > 0 && after.gap > 0) wishes.zoom(before.gap / after.gap, after.x, after.y);
    wishes.drag(after.x - before.x, after.y - before.y, true);
  });

  const lift = (e: PointerEvent) => {
    if (!fingers.delete(e.pointerId)) return;
    if (fingers.size > 0 || e.type === "pointercancel") return;
    if (!press.moved) wishes.tap(press.x, press.y);
    else if (e.timeStamp - speed.at < 60) wishes.release(speed.x, speed.y, press.other);
  };
  on("pointerup", lift);
  on("pointercancel", lift);
  on("pointerleave", () => wishes.hover(null));
  on("contextmenu", (e) => e.preventDefault());

  on("wheel", (e) => {
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 18 : 1;
    const at = spot(e);
    // A trackpad's pinch arrives as a wheel with Ctrl held, in much smaller steps.
    if (e.deltaY !== 0) wishes.zoom(Math.exp(Math.max(-120, Math.min(120, e.deltaY * unit)) * (e.ctrlKey ? 0.011 : 0.0022)), at.x, at.y);
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) wishes.drag(-e.deltaX * unit, 0, false);
  });

  return () => stop.abort();
}
