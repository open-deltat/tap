import { Mesh, PerspectiveCamera, Points, Scene, Vector3, WebGLRenderer } from "three";
import { SEAT_TOTAL, seatPlace, type Section } from "../bowl";
import { pickStand, type StandHit, type Vec3 } from "../pick";
import {
  blendPose,
  clearOfStands,
  ease,
  flight,
  isNear,
  lookAround,
  move,
  NEAR,
  orbitPose,
  pixelScale,
  seatEye,
  seatPose,
  sectionView,
  standInView,
  standView,
  turn,
  wholeView,
  zoom,
  type Frame,
  type Orbit,
  type Pose,
  type SeatLook,
} from "../view";
import { BEAM_SECONDS, createBeams, type Beam } from "./beams";
import { createBoxes } from "./boxes";
import { buildingGeometry } from "./building";
import { listen } from "./gestures";
import { createGround } from "./ground";
import { createLabels, type Pin, type StandLabel } from "./labels";
import { createLight } from "./light";
import { PALETTES, type Theme } from "./palette";
import { createPeople } from "./people";
import { createRoof } from "./roof";
import { createSeats } from "./seats";
import { solidMesh } from "./solids";

// Puts the stadium on the page and moves the camera through it. Draws only while something changes.

export interface ViewState {
  place: "whole" | "away" | "seat";
  /** Near enough to choose seats. A drag then moves along the stand instead of turning. */
  near: boolean;
  /** The stand in front of the camera. */
  section: number | null;
}

export interface Pointed {
  section: Section;
  cell: number | null;
  /** Near enough to mean this seat; from further away it means the stand. */
  near: boolean;
}

export interface SceneEvents {
  /** The first picture is on the page. */
  ready(): void;
  view(state: ViewState): void;
  tap(hit: Pointed): void;
  /** What to say about the place under the mouse. */
  describe(hit: Pointed): string | null;
  /** The graphics card gave up; the list has to take over. */
  lost(): void;
}

export interface StadiumScene {
  setTheme(theme: Theme): void;
  setFrame(insets: { top: number; bottom: number }): void;
  /** Null while the seats of another show are on their way. */
  setSeats(states: Uint8Array | null): void;
  setLabels(labels: readonly StandLabel[]): void;
  setMine(seats: readonly { section: Section; cell: number; text: string | null }[]): void;
  flyTo(section: Section): void;
  whole(): void;
  sit(section: Section, cell: number): void;
  standUp(): void;
  zoomBy(factor: number): void;
  /** A press on an arrow: turns or moves, whichever a drag does here. */
  nudge(right: number, up: number): void;
  /** Swaps what a plain drag does: turning, or moving. Null leaves it to the distance. */
  dragDoes(what: "turn" | "move" | null): void;
  /** The view from a seat, drawn small into another canvas. */
  peek(section: Section, cell: number, into: HTMLCanvasElement): void;
  stats(): { triangles: number; calls: number; ratio: number };
  dispose(): void;
}

const smooth = (from: number, to: number, v: number) => {
  const k = Math.min(1, Math.max(0, (v - from) / (to - from)));
  return k * k * (3 - 2 * k);
};
const FLIGHT_SECONDS = 1.15;
const SIT_SECONDS = 1.3;
const REVEAL_SECONDS = 0.9;
/** Closer than this the stand in front has shaped seats and the others step back. */
const DETAIL = 62;

interface Seated {
  section: Section;
  eye: Vec3;
  home: SeatLook;
  look: SeatLook;
  goal: SeatLook;
}

export function createStadium(host: HTMLElement, layer: HTMLElement, events: SceneEvents, still: boolean): StadiumScene {
  // Throws where there is no WebGL, before anything has been added to the page.
  const renderer = new WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
  const canvas = renderer.domElement;
  canvas.className = "absolute inset-0 h-full w-full touch-none select-none outline-none";
  canvas.setAttribute("aria-hidden", "true");
  renderer.setClearColor(0, 0);
  host.append(canvas);

  const shared = { uPixels: { value: 1 }, uTime: { value: 0 } };
  const light = createLight();
  const ground = createGround(light);
  const seats = createSeats(light, shared);
  const people = createPeople(light, shared);
  const boxes = createBoxes(light);
  const beams = createBeams(shared);
  const roof = createRoof(light, shared);
  const labels = createLabels(layer);
  const scene = new Scene();
  scene.add(...ground.meshes, solidMesh(buildingGeometry(), light), ...seats.meshes, ...people.meshes, ...boxes.meshes, ...roof.objects, beams.mesh);
  const camera = new PerspectiveCamera(30, 1, 1, 1000);

  const born = performance.now();
  const seconds = () => (performance.now() - born) / 1000;
  const state = {
    frame: { width: host.clientWidth || 1, height: host.clientHeight || 1, top: 0, bottom: 0 } as Frame,
    ratio: Math.min(window.devicePixelRatio || 1, 2),
    orbit: null as Orbit | null,
    goal: null as Orbit | null,
    flying: null as { from: Orbit; to: Orbit; start: number } | null,
    seated: null as Seated | null,
    blending: null as { from: Pose; start: number; seatedAtStart: number } | null,
    pose: null as Pose | null,
    dragDoes: null as "turn" | "move" | null,
    lit: null as number | null,
    mine: [] as Beam[],
    arrivals: [] as Beam[],
    told: "",
    next: 0,
    last: 0,
    slow: 0,
    ready: false,
    gone: false,
  };
  state.orbit = state.goal = wholeView(state.frame);

  const orbitNow = () => state.orbit ?? wholeView(state.frame);
  const goalNow = () => state.goal ?? orbitNow();

  function invalidate() {
    if (state.next === 0 && state.ready && !state.gone && !document.hidden) state.next = requestAnimationFrame(draw);
  }

  /** Moves everything that moves by one step, and says whether anything is still on its way. */
  function advance(step: number): boolean {
    const now = seconds();
    shared.uTime.value = now;
    let moving = false;

    if (state.flying) {
      const k = still ? 1 : Math.min(1, (now - state.flying.start) / FLIGHT_SECONDS);
      state.orbit = state.goal = flight(state.flying.from, state.flying.to, ease(k));
      if (k < 1) moving = true;
      else state.flying = null;
    } else {
      const [at, goal] = [orbitNow(), goalNow()];
      const rest = Math.hypot(goal.target.x - at.target.x, goal.target.y - at.target.y, goal.target.z - at.target.z) / at.distance + Math.abs(goal.azimuth - at.azimuth) + Math.abs(goal.elevation - at.elevation) + Math.abs(goal.distance / at.distance - 1);
      if (still || rest < 0.0004) state.orbit = goal;
      else {
        state.orbit = flight(at, goal, 1 - Math.exp(-step * 13));
        moving = true;
      }
    }

    const seated = state.seated;
    if (seated) {
      const k = still ? 1 : 1 - Math.exp(-step * 13);
      const gap = { yaw: seated.goal.yaw - seated.look.yaw, pitch: seated.goal.pitch - seated.look.pitch, fov: seated.goal.fov - seated.look.fov };
      seated.look = { yaw: seated.look.yaw + gap.yaw * k, pitch: seated.look.pitch + gap.pitch * k, fov: seated.look.fov + gap.fov * k };
      if (Math.abs(gap.yaw) + Math.abs(gap.pitch) + Math.abs(gap.fov) / 60 > 0.0006) moving = true;
    }
    if (state.blending && (still || now - state.blending.start >= SIT_SECONDS)) state.blending = null;
    if (state.blending) moving = true;

    if (state.lit !== null) {
      seats.view.uReveal.value = still ? 1 : Math.min(1, (now - state.lit) / REVEAL_SECONDS);
      if (seats.view.uReveal.value < 1) moving = true;
    }
    if (state.arrivals.length > 0) {
      moving = true;
      const fresh = state.arrivals.filter((b) => b.since !== null && now - b.since < BEAM_SECONDS);
      if (fresh.length < state.arrivals.length) {
        state.arrivals = fresh;
        beams.set([...state.mine, ...fresh]);
      }
    }
    return moving;
  }

  /** How seated the picture is right now: 0 in the air, 1 on a seat. */
  function seatedness(): number {
    const to = state.seated ? 1 : 0;
    if (!state.blending) return to;
    const k = ease((seconds() - state.blending.start) / SIT_SECONDS);
    return state.blending.seatedAtStart + (to - state.blending.seatedAtStart) * k;
  }

  function poseNow(): Pose {
    const to = state.seated ? seatPose(state.seated.eye, state.seated.look) : orbitPose(clearOfStands(orbitNow()));
    if (!state.blending) return to;
    return blendPose(state.blending.from, to, ease((seconds() - state.blending.start) / SIT_SECONDS));
  }

  function aim(pose: Pose, width: number, height: number, shift: number, distance: number, seat: number) {
    camera.fov = pose.fov;
    camera.aspect = width / height;
    camera.near = seat > 0.02 ? 0.25 : Math.max(0.6, distance * 0.08);
    camera.far = distance + 700;
    camera.position.set(pose.eye.x, pose.eye.y, pose.eye.z);
    camera.lookAt(pose.eye.x + pose.look.x, pose.eye.y + pose.look.y, pose.eye.z + pose.look.z);
    if (shift === 0) camera.clearViewOffset();
    else camera.setViewOffset(width, height, 0, -shift, width, height);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    shared.uPixels.value = pixelScale(height, pose.fov) * state.ratio;
    people.aim(camera.position);
    const seen = smooth(85, 190, distance);
    roof.show(seen + (1 - seen) * seat, seat);
  }

  const point = new Vector3();
  function project(at: Vec3): { x: number; y: number } | null {
    point.set(at.x, at.y, at.z).project(camera);
    if (point.z > 1 || Math.abs(point.x) > 1.05 || Math.abs(point.y) > 1.05) return null;
    return { x: ((point.x + 1) / 2) * state.frame.width, y: ((1 - point.y) / 2) * state.frame.height };
  }

  function tellView() {
    const [orbit, whole] = [goalNow(), wholeView(state.frame)];
    const section = state.seated?.section ?? standInView(orbit);
    const home = orbit.distance > whole.distance * 0.92 && Math.hypot(orbit.target.x - whole.target.x, orbit.target.z - whole.target.z) < 12;
    const view: ViewState = { place: state.seated ? "seat" : home ? "whole" : "away", near: isNear(orbit), section: section?.index ?? null };
    const said = JSON.stringify(view);
    if (said === state.told) return;
    state.told = said;
    events.view(view);
  }

  function draw(now: number) {
    state.next = 0;
    const gap = state.last === 0 ? 0 : now - state.last;
    const moving = advance(Math.min(0.05, gap === 0 ? 0.016 : gap / 1000));
    const { width, height, top, bottom } = state.frame;
    const orbit = orbitNow();
    const seat = seatedness();
    const pose = poseNow();
    state.pose = pose;

    const inFront = state.seated?.section ?? standInView(orbit);
    const close = state.seated !== null || orbit.distance < DETAIL;
    seats.detail(close && inFront && !inFront.isBox ? inFront.index : null);
    seats.view.uFocus.value = inFront?.index ?? -1;
    seats.view.uFocused.value = (1 - smooth(DETAIL * 0.7, DETAIL * 1.5, orbit.distance)) * (1 - seat);

    // The title only needs its room while it is there: it leaves once a stand fills the picture.
    const titled = smooth(NEAR * 0.7, NEAR * 1.6, orbit.distance) * (1 - seat);
    aim(pose, width, height, ((top - bottom) / 2) * titled, orbit.distance, seat);
    renderer.render(scene, camera);
    labels.place(project, seat > 0.02 ? null : orbit, pixelScale(height, pose.fov) / orbit.distance, width);
    tellView();

    // Too many slow frames in a row: fewer pixels, rather than a picture that stutters.
    state.last = moving ? now : 0;
    state.slow = gap > 24 && gap < 200 ? state.slow + 1 : 0;
    if (state.slow > 24 && state.ratio > 1) {
      state.ratio = Math.max(1, state.ratio * 0.75);
      state.slow = 0;
      resize();
    }
    if (moving) invalidate();
  }

  function resize() {
    const home = state.told === "" || state.told.includes('"whole"');
    state.frame = { ...state.frame, width: host.clientWidth || 1, height: host.clientHeight || 1 };
    renderer.setPixelRatio(state.ratio);
    renderer.setSize(state.frame.width, state.frame.height, false);
    if (home && !state.flying) state.orbit = state.goal = wholeView(state.frame);
    invalidate();
  }

  function flyOrbit(to: Orbit) {
    state.flying = { from: orbitNow(), to, start: seconds() };
    state.goal = to;
    invalidate();
  }

  function blend() {
    if (state.pose) state.blending = { from: state.pose, start: seconds(), seatedAtStart: seatedness() };
    invalidate();
  }

  function steer(change: (o: Orbit) => Orbit) {
    if (state.flying) state.goal = orbitNow();
    state.flying = null;
    state.goal = clearOfStands(change(goalNow()));
    invalidate();
  }

  function hitAt(x: number, y: number): StandHit | null {
    point.set((x / state.frame.width) * 2 - 1, 1 - (y / state.frame.height) * 2, 0.5).unproject(camera).sub(camera.position).normalize();
    return pickStand(camera.position, point);
  }

  const turns = (other: boolean) => ((state.dragDoes ?? (isNear(goalNow()) ? "move" : "turn")) === "turn") !== other;

  function drag(dx: number, dy: number, other: boolean, byRows = false) {
    const { height } = state.frame;
    if (state.seated) {
      const angle = (state.seated.goal.fov * Math.PI) / 180 / height;
      state.seated.goal = lookAround(state.seated.goal, state.seated.home, -dx * angle, dy * angle);
      return invalidate();
    }
    if (turns(other)) return steer((o) => turn(o, (dx / height) * 2.6, (dy / height) * 1.8));
    const metre = goalNow().distance / pixelScale(height, 30);
    steer((o) => move(o, -dx * metre, (dy * metre) / Math.max(0.5, Math.sin(o.elevation)), byRows));
  }

  const stopListening = listen(canvas, {
    drag,
    release: (vx, vy, other) => {
      if (!still) drag(vx * 0.09, vy * 0.09, other);
    },
    zoom(factor, x, y) {
      if (state.seated) {
        state.seated.goal = { ...state.seated.goal, fov: Math.min(72, Math.max(18, state.seated.goal.fov * factor)) };
        return invalidate();
      }
      const hit = factor < 1 ? hitAt(x, y) : null;
      steer((o) => zoom(o, factor, wholeView(state.frame), hit?.point));
    },
    tap(x, y) {
      const hit = state.seated ? null : hitAt(x, y);
      if (!hit) return;
      const near = orbitNow().distance < DETAIL;
      // Boxes and the few club rows fit the picture whole; a big stand opens where it was tapped.
      if (!near) flyOrbit(hit.section.ring % 2 === 1 ? sectionView(hit.section, state.frame) : standView({ theta: hit.theta, depth: hit.depth }, state.frame));
      events.tap({ section: hit.section, cell: hit.cell, near });
    },
    hover(at) {
      const hit = at && !state.seated && !state.flying ? hitAt(at.x, at.y) : null;
      const near = orbitNow().distance < DETAIL;
      const lit = hit && !near ? hit.section.index : -1;
      canvas.style.cursor = hit ? "pointer" : "grab";
      if (seats.view.uHover.value !== lit) {
        seats.view.uHover.value = lit;
        invalidate();
      }
      labels.setHint(hit && events.describe({ section: hit.section, cell: hit.cell, near }), at?.x, at?.y);
    },
  });

  const watchSize = new ResizeObserver(resize);
  watchSize.observe(host);
  const stop = new AbortController();
  document.addEventListener(
    "visibilitychange",
    () => {
      cancelAnimationFrame(state.next);
      state.next = 0;
      state.last = 0;
      invalidate();
    },
    { signal: stop.signal },
  );
  canvas.addEventListener("webglcontextlost", () => !state.gone && events.lost(), { signal: stop.signal });
  resize();
  // Shaders are built in the background; drawing before they are done would stop the page for them.
  void renderer.compileAsync(scene, camera).then(() => {
    if (state.gone) return;
    state.ready = true;
    draw(performance.now());
    events.ready();
  });

  return {
    setTheme(theme) {
      const palette = PALETTES[theme];
      for (const part of [light, ground, seats, people, roof]) part.apply(palette);
      beams.apply(palette, theme === "dark");
      invalidate();
    },
    setFrame(insets) {
      state.frame = { ...state.frame, ...insets };
      resize();
    },
    setSeats(states) {
      const now = states ?? new Uint8Array(SEAT_TOTAL);
      const arrived = seats.update(now);
      people.update(seats.all);
      boxes.update(now);
      if (states) state.lit ??= seconds();
      else state.lit = null;
      if (!states) seats.view.uReveal.value = 0;
      if (arrived.length > 0) {
        const spots = arrived.slice(0, 200).map((i) => ({ at: { x: seats.all.iPlace[i * 4], y: seats.all.iPlace[i * 4 + 1], z: seats.all.iPlace[i * 4 + 2] }, since: shared.uTime.value }));
        state.arrivals = [...state.arrivals, ...spots];
        beams.set([...state.mine, ...state.arrivals]);
      }
      invalidate();
    },
    setLabels(next) {
      labels.setStands(next);
      invalidate();
    },
    setMine(mine) {
      const spots = mine.map((m) => ({ ...m, place: seatPlace(m.section, m.cell) }));
      state.mine = spots.map(({ place }) => ({ at: place, since: null }));
      beams.set([...state.mine, ...state.arrivals]);
      labels.setPins(spots.flatMap(({ place, text, section }): Pin[] => (text ? [{ at: { ...place, y: place.y + (section.isBox ? 3.4 : 1.35) }, text }] : [])));
      invalidate();
    },
    flyTo(section) {
      if (state.seated) blend();
      state.seated = null;
      flyOrbit(sectionView(section, state.frame));
    },
    whole() {
      if (state.seated) blend();
      state.seated = null;
      flyOrbit(wholeView(state.frame));
    },
    sit(section, cell) {
      blend();
      const { eye, look } = seatEye(section, cell);
      state.seated = { section, eye, home: look, look, goal: look };
      seats.view.uHover.value = -1;
    },
    standUp() {
      if (!state.seated) return;
      blend();
      state.seated = null;
    },
    zoomBy(factor) {
      if (state.seated) state.seated.goal = { ...state.seated.goal, fov: Math.min(72, Math.max(18, state.seated.goal.fov * factor)) };
      else steer((o) => zoom(o, factor, wholeView(state.frame)));
      invalidate();
    },
    nudge(right, up) {
      const step = Math.min(state.frame.width, state.frame.height) * 0.22;
      drag(-right * step, up * step, false, true);
    },
    dragDoes(what) {
      state.dragDoes = what;
    },
    peek(section, cell, into) {
      const context = into.getContext("2d");
      if (!context || !state.ready) return;
      const { eye, look } = seatEye(section, cell);
      const { ratio } = state;
      const [w, h] = [into.width / ratio, into.height / ratio];
      aim(seatPose(eye, look), w, h, 0, 200, 1);
      seats.view.uFocused.value = 0;
      const reveal = seats.view.uReveal.value;
      seats.view.uReveal.value = 1;
      renderer.setScissorTest(true);
      renderer.setViewport(0, 0, w, h);
      renderer.setScissor(0, 0, w, h);
      renderer.render(scene, camera);
      context.clearRect(0, 0, into.width, into.height);
      context.drawImage(canvas, 0, canvas.height - into.height, into.width, into.height, 0, 0, into.width, into.height);
      renderer.setScissorTest(false);
      renderer.setViewport(0, 0, state.frame.width, state.frame.height);
      seats.view.uReveal.value = reveal;
      // The big picture has to be drawn again before the browser shows the canvas.
      cancelAnimationFrame(state.next);
      draw(performance.now());
    },
    stats: () => ({ triangles: renderer.info.render.triangles, calls: renderer.info.render.calls, ratio: state.ratio }),
    dispose() {
      state.gone = true;
      cancelAnimationFrame(state.next);
      stop.abort();
      stopListening();
      watchSize.disconnect();
      scene.traverse((o) => {
        if (!(o instanceof Mesh || o instanceof Points)) return;
        o.geometry.dispose();
        for (const m of [o.material].flat()) m.dispose();
      });
      renderer.dispose();
      // Browsers allow only a few contexts; without this the old one lingers until it is collected.
      renderer.forceContextLoss();
      canvas.remove();
      layer.replaceChildren();
    },
  };
}

