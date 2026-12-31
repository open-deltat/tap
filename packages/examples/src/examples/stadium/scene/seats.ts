import { BufferAttribute, Color, DoubleSide, InstancedBufferAttribute, InstancedBufferGeometry, Mesh, ShaderMaterial, Vector3 } from "three";
import { PROFILE, SEAT_TOTAL, SECTIONS, sectionPlaces, withNeighbours, type Section } from "../bowl";
import { SEAT } from "../seat-states";
import { LIGHT, type Light } from "./light";
import type { Palette } from "./palette";
import { chairGeometry, instanced } from "./shapes";

// All seats in one draw call. From far away a seat is a tile that fills its place on the slope, so
// the stands read as one calm surface; as the camera comes closer the same two faces fold into a
// seat and a back. The stand in front of the camera gets fully shaped seats instead.

const firstOf = (ring: number) => SECTIONS.findIndex((s) => s.ring === ring);
/** Seats that are seats: the boxes come last in the list and are built, not drawn here. */
export const POOL = SECTIONS.filter((s) => !s.isBox).reduce((n, s) => n + s.capacity, 0);

const COMMON = /* glsl */ `
attribute vec4 iPlace;
attribute vec3 iKind;
attribute float iWide, iSince;
uniform vec3 uFree, uTaken, uMine, uUnknown, uArrival;
uniform float uPixels, uTime, uReveal, uHover, uFocus, uFocused;
varying vec3 vColour, vNormal, vWorld;
// How far up its back a club seat is here, for the pale headrest; below 0 there is none.
varying float vRest;

vec3 toWorld(vec3 v) {
  float c = cos(iPlace.w), s = sin(iPlace.w);
  return vec3(v.z * c + v.x * s, v.y, v.z * s - v.x * c);
}

bool isSection(float which) { return abs(iKind.y - which) < 0.5; }
bool isClub() { return iKind.y > ${firstOf(1)}.0 - 0.5 && iKind.y < ${firstOf(2)}.0 - 0.5 && iKind.x > 0.5 && iKind.x < 2.5; }

vec3 seatColour(float near) {
  float state = iKind.x;
  float speck = iKind.z / 255.0 - 0.5;
  float turn = fract((iPlace.w + 1.5708) / 6.28319);
  vec3 free = uFree * (1.0 + speck * 0.16);
  // From afar a taken seat is a speck of a crowd: lighter and darker ones side by side.
  vec3 taken = mix(uTaken * (1.0 + speck * 1.1), uFree * 0.62, near);
  vec3 c = state < 0.5 ? uUnknown : state < 1.5 ? free : state < 2.5 ? taken : uMine;
  c = mix(uUnknown, c, smoothstep(0.0, 0.12, uReveal * 1.12 - turn));
  if (state < 2.5 && !isSection(uFocus)) c = mix(c, mix(vec3(dot(c, vec3(0.3, 0.6, 0.1))), c, 0.8) * 0.72, uFocused);
  if (isSection(uHover)) c *= 1.45;
  float fresh = clamp(1.0 - (uTime - iSince) / 1.6, 0.0, 1.0);
  return mix(c, uArrival * 1.4, fresh * fresh);
}`;

const FAR_VERTEX = /* glsl */ `
${COMMON}
attribute vec3 aFace;
uniform vec3 uTiers[3], uDetail;
void main() {
  vec3 tier = uTiers[iKind.y < ${firstOf(1)}.0 ? 0 : iKind.y < ${firstOf(2)}.0 ? 1 : 2];
  float near = smoothstep(4.0, 9.0, uPixels * 0.5 / distance(cameraPosition, iPlace.xyz));
  bool back = aFace.z > 0.5;
  // The tile: from the step's front edge up to the next one.
  float along = (aFace.z + aFace.y) * 0.5;
  vec3 tile = vec3(aFace.x * iWide, along * tier.y + 0.05, (along - 0.6) * tier.x);
  vec3 chair = back ? vec3(aFace.x * 0.44, mix(0.44, 0.84, aFace.y), mix(0.16, 0.25, aFace.y)) : vec3(aFace.x * 0.44, 0.42, mix(-0.26, 0.16, aFace.y));
  vec3 n = mix(normalize(vec3(0.0, tier.x, -tier.y)), back ? vec3(0.0, 0.22, -0.97) : vec3(0.0, 1.0, 0.0), near);
  bool shaped = isSection(uDetail.x) || isSection(uDetail.y) || isSection(uDetail.z);
  vec3 world = iPlace.xyz + (shaped ? vec3(0.0) : toWorld(mix(tile, chair, near)));
  vRest = back && isClub() ? aFace.y : -1.0;
  // Between far and near, the shade under each row draws the rows, once they are wide enough for it.
  float rows = smoothstep(1.6, 4.5, uPixels * 0.6 / distance(cameraPosition, iPlace.xyz)) * (1.0 - near);
  float fold = back ? aFace.y : 1.0 - aFace.y;
  vColour = seatColour(near) * (1.0 - rows * 0.5 * (1.0 - along) * (1.0 - along)) * (1.0 - near * 0.5 * (1.0 - fold));
  vNormal = toWorld(n);
  vWorld = world;
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
}`;

const NEAR_VERTEX = /* glsl */ `
${COMMON}
void main() {
  vec3 world = iPlace.xyz + toWorld(position);
  // Shade where light doesn't reach: in the fold between seat and back, and under the seat.
  float fold = position.y > 0.47 ? smoothstep(0.42, 0.74, position.y) : 1.0 - smoothstep(-0.22, 0.2, position.z);
  float lift = smoothstep(0.34, 0.42, position.y);
  vColour = seatColour(1.0) * mix(0.42, 1.0, fold) * mix(0.25, 1.0, lift);
  vNormal = toWorld(normal);
  vWorld = world;
  vRest = isClub() && position.z > 0.12 ? (position.y - 0.44) / 0.42 : -1.0;
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
}`;

const FRAGMENT = /* glsl */ `
${LIGHT}
uniform vec3 uRest;
varying vec3 vColour, vNormal, vWorld;
varying float vRest;
void main() {
  vec3 n = normalize(gl_FrontFacing ? vNormal : -vNormal);
  float soft = fwidth(vRest) + 0.02;
  vec3 c = mix(vColour, uRest, smoothstep(0.66 - soft, 0.66 + soft, vRest) * step(0.0, vRest) * 0.8);
  gl_FragColor = vec4(grain(lit(c, n, vWorld)), 1.0);
  #include <colorspace_fragment>
}`;

/** For anything whose vertices already know their colour. */
export const PLAIN_FRAGMENT = /* glsl */ `
${LIGHT}
varying vec3 vColour, vNormal, vWorld;
void main() {
  vec3 n = normalize(gl_FrontFacing ? vNormal : -vNormal);
  gl_FragColor = vec4(grain(lit(vColour, n, vWorld)), 1.0);
  #include <colorspace_fragment>
}`;

/** Two faces of four corners each: across, along, and which face. */
function tileGeometry(): InstancedBufferGeometry {
  const corners = [0, 1].flatMap((face) => [[-0.5, 0], [0.5, 0], [0.5, 1], [-0.5, 1]].flatMap(([u, v]) => [u, v, face]));
  const g = new InstancedBufferGeometry();
  g.setAttribute("position", new BufferAttribute(new Float32Array(corners.length), 3));
  g.setAttribute("aFace", new BufferAttribute(new Float32Array(corners), 3));
  g.setIndex([0, 2, 1, 0, 3, 2, 4, 6, 5, 4, 7, 6]);
  g.instanceCount = POOL;
  return g;
}

/** Repeatable, so the crowd does not flicker when it is drawn again. */
const speck = (i: number) => Math.floor((Math.abs(Math.sin(i * 127.1 + 311.7) * 43758.5453) % 1) * 255);

/** Per seat: where it stands; its state, section and speck; its width; when it was last taken. */
const PARTS = { iPlace: 4, iKind: 3, iWide: 1, iSince: 1 } as const;

function seatArrays(count: number) {
  return { iPlace: new Float32Array(count * 4), iKind: new Uint8Array(count * 3), iWide: new Float32Array(count), iSince: new Float32Array(count).fill(-100) };
}
export type SeatArrays = ReturnType<typeof seatArrays>;

function allSeats(): SeatArrays {
  const all = seatArrays(SEAT_TOTAL);
  for (const section of SECTIONS)
    sectionPlaces(section).forEach((p, cell) => {
      const i = section.firstSeat + cell;
      all.iPlace.set([p.x, p.y, p.z, p.theta], i * 4);
      all.iKind.set([SEAT.unknown, section.index, speck(i)], i * 3);
      all.iWide[i] = p.width;
    });
  return all;
}

function attach(g: InstancedBufferGeometry, arrays: SeatArrays) {
  const attributes = {
    iPlace: new InstancedBufferAttribute(arrays.iPlace, PARTS.iPlace),
    iKind: new InstancedBufferAttribute(arrays.iKind, PARTS.iKind),
    iWide: new InstancedBufferAttribute(arrays.iWide, PARTS.iWide),
    iSince: new InstancedBufferAttribute(arrays.iSince, PARTS.iSince),
  };
  for (const [name, attribute] of Object.entries(attributes)) g.setAttribute(name, attribute);
  return attributes;
}

export function createSeats(light: Light, shared: { uPixels: { value: number }; uTime: { value: number } }) {
  const [free, taken, mine, unknown, arrival, rest] = Array.from({ length: 6 }, () => new Color());
  const view = { uReveal: { value: 0 }, uHover: { value: -1 }, uFocus: { value: -1 }, uFocused: { value: 0 } };
  const detailed = { value: new Vector3(-1, -1, -1) };
  let shaped: Section[] = [];
  const uniforms = {
    ...light.uniforms,
    ...shared,
    ...view,
    uDetail: detailed,
    uFree: { value: free },
    uTaken: { value: taken },
    uMine: { value: mine },
    uUnknown: { value: unknown },
    uArrival: { value: arrival },
    uRest: { value: rest },
    uTiers: { value: PROFILE.slice(0, 3).map((p) => new Vector3(p.tread, p.rise, 0)) },
  };
  const material = (vertexShader: string) => new ShaderMaterial({ vertexShader, fragmentShader: FRAGMENT, uniforms, side: DoubleSide });

  const all = allSeats();
  const far = tileGeometry();
  const farParts = attach(far, all);
  const close = seatArrays(3 * Math.max(...SECTIONS.map((s) => s.capacity)));
  const near = instanced(chairGeometry());
  const nearParts = attach(near, close);
  const farMesh = new Mesh(far, material(FAR_VERTEX));
  const nearMesh = new Mesh(near, material(NEAR_VERTEX));
  nearMesh.visible = false;
  for (const m of [farMesh, nearMesh]) m.frustumCulled = false;

  const copyDetail = () => {
    let at = 0;
    for (const { firstSeat: from, capacity } of shaped) {
      const to = from + capacity;
      close.iPlace.set(all.iPlace.subarray(from * PARTS.iPlace, to * PARTS.iPlace), at * PARTS.iPlace);
      close.iKind.set(all.iKind.subarray(from * PARTS.iKind, to * PARTS.iKind), at * PARTS.iKind);
      close.iWide.set(all.iWide.subarray(from, to), at);
      close.iSince.set(all.iSince.subarray(from, to), at);
      at += capacity;
    }
    near.instanceCount = at;
    if (at > 0) for (const part of Object.values(nearParts)) part.needsUpdate = true;
  };

  return {
    meshes: [farMesh, nearMesh],
    all,
    view,
    apply(p: Palette) {
      free.set(p.seat.free);
      taken.set(p.seat.taken);
      mine.set(p.seat.mine);
      unknown.set(p.seat.unknown);
      arrival.set(p.arrival);
      rest.set(p.seat.rest);
    },
    /** Takes over new states and says which seats somebody else has just taken. */
    update(states: Uint8Array): number[] {
      const arrived: number[] = [];
      for (let i = 0; i < SEAT_TOTAL; i++) {
        const before = all.iKind[i * 3];
        if (before === states[i]) continue;
        all.iKind[i * 3] = states[i];
        if (states[i] !== SEAT.taken || before === SEAT.unknown) continue;
        all.iSince[i] = shared.uTime.value;
        arrived.push(i);
      }
      farParts.iKind.needsUpdate = true;
      if (arrived.length > 0) farParts.iSince.needsUpdate = true;
      copyDetail();
      return arrived;
    },
    /** Gives a stand and the ones beside it shaped seats, and takes them away again with null. */
    detail(section: number | null) {
      if ((section ?? -1) === detailed.value.x) return;
      shaped = section === null ? [] : withNeighbours(SECTIONS[section]);
      const [a = -1, b = -1, c = -1] = shaped.map((s) => s.index);
      detailed.value.set(a, b, c);
      nearMesh.visible = section !== null;
      copyDetail();
    },
  };
}
