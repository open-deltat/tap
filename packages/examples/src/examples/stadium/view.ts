// Where the camera is and how it moves, without the camera: numbers in, numbers out. A view turns
// around a point it looks at. Near a stand, that point glides along the rows and the view turns
// with the curve, so the stand always faces the person.

import { OUTER_DEPTH, PROFILE, SECTIONS, sectionCentre, surfaceHeight, seatPlace, type Section } from "./bowl";
import { locate, pointAt, walk, wrapTheta } from "./oval";
import type { Vec3 } from "./pick";

export interface Orbit {
  target: Vec3;
  /** Direction from the target to the eye in plan, and how steeply it looks down. */
  azimuth: number;
  elevation: number;
  distance: number;
}

export interface Pose {
  eye: Vec3;
  /** Unit vector. */
  look: Vec3;
  fov: number;
}

/** Free part of the picture in pixels, once the title and the buttons have taken theirs. */
export interface Frame {
  width: number;
  height: number;
  top: number;
  bottom: number;
}

export const ORBIT_FOV = 30;
export const SEAT_FOV = 62;
export const NEAREST = 9;
/** Closer than this, a drag moves along the stands; further away, it turns the stadium. */
export const NEAR = 110;
export const ASKEW = 0.34;
const LOWEST = 0.16;
const STEEPEST = 1.45;
const EYE_ABOVE_STEP = 1.25;
const RADIANS = Math.PI / 180;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const mix = (a: number, b: number, k: number) => a + (b - a) * k;
const mixVec = (a: Vec3, b: Vec3, k: number): Vec3 => ({ x: mix(a.x, b.x, k), y: mix(a.y, b.y, k), z: mix(a.z, b.z, k) });

/** The way round from one angle to another that is shorter than half a turn. */
function shortWay(from: number, to: number): number {
  const d = (to - from) % (2 * Math.PI);
  if (d > Math.PI) return d - 2 * Math.PI;
  return d < -Math.PI ? d + 2 * Math.PI : d;
}

export const ease = (k: number) => 1 - Math.pow(1 - k, 3) * (1 - k * 0.2);

/** Pixels per metre at one metre's distance, for a picture this high. */
export function pixelScale(height: number, fov: number): number {
  return height / (2 * Math.tan((fov * RADIANS) / 2));
}

export function orbitPose(o: Orbit): Pose {
  const flat = Math.cos(o.elevation);
  const back = { x: flat * Math.cos(o.azimuth), y: Math.sin(o.elevation), z: flat * Math.sin(o.azimuth) };
  return {
    eye: { x: o.target.x + back.x * o.distance, y: o.target.y + back.y * o.distance, z: o.target.z + back.z * o.distance },
    look: { x: -back.x, y: -back.y, z: -back.z },
    fov: ORBIT_FOV,
  };
}

/** The corners of the building that have to stay in the picture. */
const OUTLINE: readonly Vec3[] = Array.from({ length: 24 }, (_, i) => (i / 24) * Math.PI * 2).flatMap((theta) => [
  { ...pointAt(theta, OUTER_DEPTH + 2), y: 0 },
  { ...pointAt(theta, OUTER_DEPTH + 7), y: 43 },
  { ...pointAt(theta, OUTER_DEPTH - 10), y: 52 },
]);

/** The view of the whole stadium: from the side it is widest, as close as it still fits. */
export function wholeView(frame: Frame): Orbit {
  const free = Math.max(120, frame.height - frame.top - frame.bottom);
  const upright = frame.width < free * 1.05;
  // Upright, a steeper look fills more of the height.
  const base = { target: { x: 0, y: 12, z: 0 }, azimuth: upright ? 0.12 : Math.PI / 2 - 0.42, elevation: upright ? 1 : 0.72 };
  const scale = pixelScale(frame.height, ORBIT_FOV);
  /** What the building takes up in the picture, and how far to the right its middle is. */
  const outline = (distance: number) => {
    const { eye, look } = orbitPose({ ...base, distance });
    const side = { x: -Math.sin(base.azimuth), z: Math.cos(base.azimuth) };
    const rise = Math.cos(base.elevation);
    const up = { x: -Math.cos(base.azimuth) * Math.sin(base.elevation), y: rise, z: -Math.sin(base.azimuth) * Math.sin(base.elevation) };
    const spots = OUTLINE.map((p) => {
      const d = { x: p.x - eye.x, y: p.y - eye.y, z: p.z - eye.z };
      const deep = d.x * look.x + d.y * look.y + d.z * look.z;
      return { x: ((d.x * side.x + d.z * side.z) / deep) * scale, y: ((d.x * up.x + d.y * up.y + d.z * up.z) / deep) * scale };
    });
    const [xs, ys] = [spots.map((s) => s.x), spots.map((s) => s.y)];
    const [left, right] = [Math.min(...xs), Math.max(...xs)];
    return { wide: right - left, tall: Math.max(...ys) - Math.min(...ys), off: (left + right) / 2, side };
  };
  const fits = (distance: number) => {
    const { wide, tall } = outline(distance);
    return wide <= frame.width * (upright ? 0.91 : 0.94) && tall <= free * 0.98;
  };
  let [near, far] = [120, 2400];
  for (let i = 0; i < 20; i++) {
    const mid = (near + far) / 2;
    if (fits(mid)) far = mid;
    else near = mid;
  }
  // Seen at an angle, the near end weighs more: aim beside the middle so both margins are the same.
  const { off, side } = outline(far);
  const metres = (off / scale) * far;
  return { ...base, target: { ...base.target, x: side.x * metres, z: side.z * metres }, distance: far };
}

/** In front of a stand, near enough that a seat is wide enough to tap. */
export function standView(at: { theta: number; depth: number }, frame: Frame): Orbit {
  const seatPixels = frame.width < 640 ? 32 : 27;
  return {
    target: onStands(at.theta, at.depth),
    // A little from the side: rows that run away from the eye read as a stand, not as a wall.
    azimuth: at.theta + Math.PI - ASKEW,
    elevation: 0.38,
    distance: clamp((pixelScale(frame.height, ORBIT_FOV) * 0.5) / seatPixels, NEAREST, 40),
  };
}

export function sectionView(section: Section, frame: Frame): Orbit {
  if (section.isBox) {
    const place = seatPlace(section, 0);
    const close = standView({ theta: place.theta, depth: PROFILE[section.ring].depth }, frame);
    return { ...close, target: { x: place.x, y: place.y + 1.4, z: place.z }, elevation: 0.3, distance: close.distance * (frame.width < 640 ? 1.7 : 1.25) };
  }
  const centre = sectionCentre(section);
  return standView({ theta: centre.theta, depth: locate(centre.x, centre.z).depth }, frame);
}

function onStands(theta: number, depth: number): Vec3 {
  return { ...pointAt(theta, depth), y: smoothHeight(depth) };
}

/** The stands' height without its jumps between tiers, so gliding over them is a glide. */
function smoothHeight(depth: number): number {
  const reach = 1.6;
  return (surfaceHeight(depth - reach) + 2 * surfaceHeight(depth) + surfaceHeight(depth + reach)) / 4;
}

export function isNear(o: Orbit): boolean {
  return o.distance < NEAR;
}

/** Turns around the target, by angles. */
export function turn(o: Orbit, sideways: number, up: number): Orbit {
  return { ...o, azimuth: o.azimuth + sideways, elevation: clamp(o.elevation + up, LOWEST, STEEPEST) };
}

/**
 * Moves what is looked at, by metres in the picture. On the stands it glides over the steps. A drag
 * follows the finger; `byRows`, for a button, follows the rows that run closest to that way instead.
 */
export function move(o: Orbit, right: number, up: number, byRows = false): Orbit {
  const { theta, depth } = locate(o.target.x, o.target.z);
  if (isNear(o) && depth > 0) {
    // How far the view is turned away from facing the stand squarely.
    const turned = shortWay(o.azimuth, theta + Math.PI);
    const askew = byRows ? Math.round(turned / (Math.PI / 2)) * (Math.PI / 2) : turned;
    const along = right * Math.cos(askew) - up * Math.sin(askew);
    const deeper = up * Math.cos(askew) + right * Math.sin(askew);
    const next = wrapTheta(walk(theta, along, depth));
    return {
      ...o,
      target: onStands(next, clamp(depth + deeper, 0.4, OUTER_DEPTH - 2.5)),
      azimuth: o.azimuth + shortWay(theta, next),
    };
  }
  const [c, s] = [Math.cos(o.azimuth), Math.sin(o.azimuth)];
  const x = o.target.x + s * right - c * up;
  const z = o.target.z - c * right - s * up;
  const reach = Math.hypot(x, z);
  const limit = Math.min(1, 105 / Math.max(reach, 1));
  const spot = { x: x * limit, z: z * limit };
  return { ...o, target: { ...spot, y: isNear(o) ? smoothHeight(locate(spot.x, spot.z).depth) : 12 } };
}

/**
 * Closer for a factor below 1, towards `point` if there is one; further away the view returns to the
 * middle, so zooming out always ends at the whole stadium.
 */
export function zoom(o: Orbit, factor: number, whole: Orbit, point?: Vec3): Orbit {
  const distance = clamp(o.distance * factor, NEAREST, whole.distance * 1.25);
  const k = 1 - distance / o.distance;
  if (k > 0) return { ...o, distance, target: point ? mixVec(o.target, point, k) : o.target };
  const back = clamp((distance - o.distance) / Math.max(1, whole.distance - o.distance), 0, 1);
  return { ...o, distance, target: mixVec(o.target, whole.target, back) };
}

/** Lifts the eye over whatever stand is in its way. */
export function clearOfStands(o: Orbit): Orbit {
  const free = (elevation: number) => {
    const { eye } = orbitPose({ ...o, elevation });
    const depth = locate(eye.x, eye.z).depth;
    return depth > OUTER_DEPTH + 3 || eye.y > surfaceHeight(Math.min(depth, OUTER_DEPTH - 0.1)) + 2.2;
  };
  for (let e = o.elevation; e < STEEPEST; e += 0.02) if (free(e)) return e === o.elevation ? o : { ...o, elevation: e };
  return { ...o, elevation: STEEPEST };
}

export function flight(from: Orbit, to: Orbit, k: number): Orbit {
  return {
    target: mixVec(from.target, to.target, k),
    azimuth: from.azimuth + shortWay(from.azimuth, to.azimuth) * k,
    elevation: mix(from.elevation, to.elevation, k),
    distance: from.distance * Math.pow(to.distance / from.distance, k),
  };
}

export interface SeatLook {
  yaw: number;
  pitch: number;
  fov: number;
}

/** Sitting down: the eyes of somebody on this seat, looking at the middle of the pitch. */
export function seatEye(section: Section, cell: number): { eye: Vec3; look: SeatLook } {
  const place = seatPlace(section, cell);
  // From a box one looks out from its balcony, in front of the glass.
  const eye = section.isBox
    ? { ...pointAt(place.theta, PROFILE[section.ring].depth - 1.2), y: place.y + 1.7 }
    : { x: place.x, y: place.y + EYE_ABOVE_STEP, z: place.z };
  const flat = Math.hypot(eye.x, eye.z);
  // A little above the pitch's middle, so the stands opposite are in the picture too.
  return { eye, look: { yaw: Math.atan2(-eye.z, -eye.x), pitch: -Math.atan2(eye.y - 7, flat), fov: SEAT_FOV } };
}

export function seatPose(eye: Vec3, l: SeatLook): Pose {
  const flat = Math.cos(l.pitch);
  return { eye, look: { x: flat * Math.cos(l.yaw), y: Math.sin(l.pitch), z: flat * Math.sin(l.yaw) }, fov: l.fov };
}

export function lookAround(l: SeatLook, home: SeatLook, sideways: number, up: number): SeatLook {
  return {
    ...l,
    yaw: home.yaw + clamp(shortWay(home.yaw, l.yaw + sideways), -1.5, 1.5),
    pitch: clamp(l.pitch + up, -0.95, 0.5),
  };
}

export function blendPose(from: Pose, to: Pose, k: number): Pose {
  const yaw = (v: Vec3) => Math.atan2(v.z, v.x);
  const pitch = (v: Vec3) => Math.asin(clamp(v.y, -1, 1));
  const look = {
    yaw: yaw(from.look) + shortWay(yaw(from.look), yaw(to.look)) * k,
    pitch: mix(pitch(from.look), pitch(to.look), k),
    fov: mix(from.fov, to.fov, k),
  };
  return seatPose(mixVec(from.eye, to.eye, k), look);
}

/** The stand the view is over, if it is close enough to choose seats. */
export function standInView(o: Orbit): Section | null {
  if (!isNear(o)) return null;
  const nearest = SECTIONS.map((s) => {
    const c = sectionCentre(s);
    return { s, gap: Math.hypot(c.x - o.target.x, (c.y - o.target.y) * 1.5, c.z - o.target.z) };
  }).reduce((a, b) => (b.gap < a.gap ? b : a));
  return nearest.gap < 40 ? nearest.s : null;
}
