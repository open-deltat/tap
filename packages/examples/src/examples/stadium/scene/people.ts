import { Color, InstancedBufferAttribute, Mesh, ShaderMaterial } from "three";
import { SEAT } from "../seat-states";
import type { Light } from "./light";
import { PALETTES, type Palette } from "./palette";
import { PLAIN_FRAGMENT, POOL, type SeatArrays } from "./seats";
import { figureGeometry, instanced, LAP, NECK } from "./shapes";

// Whoever has booked a seat sits on it: small plain figures, like the ones in an architect's model.
// That a seat is taken shows by somebody being there, not by a colour.

const CLOTHS = PALETTES.dark.cloth.length;

const VERTEX = /* glsl */ `
attribute vec4 iPlace;
attribute vec3 iLook;
uniform vec3 uCloth[${CLOTHS}], uMine;
uniform float uPixels, uTime;
varying vec3 vColour, vNormal, vWorld;
void main() {
  // Too small to be a figure, a person is the speck their seat is drawn as.
  float near = step(3.0, uPixels * 0.5 / distance(cameraPosition, iPlace.xyz));
  float age = clamp((uTime - iLook.z) / 0.45, 0.0, 1.0);
  // Nobody sits quite like their neighbour: another height, turned a little, leaning in or back.
  float other = fract(iLook.y * 37.3);
  vec3 p = position * vec3(1.0, 0.92 + iLook.y * 0.13, 1.0) * near * (1.0 - pow(1.0 - age, 3.0));
  p.z -= max(p.y - 0.5, 0.0) * (other * 0.5 - 0.12);
  float facing = iPlace.w + (iLook.y - 0.5) * 0.5;
  float c = cos(facing), s = sin(facing);
  vec3 world = iPlace.xyz + vec3(p.z * c + p.x * s, p.y, p.z * s - p.x * c);
  vNormal = vec3(normal.z * c + normal.x * s, normal.y, normal.z * s - normal.x * c);
  // Coat and trousers are picked on their own, so no two neighbours are the same person. Heads stay
  // one quiet tone: they are what the eye goes to, and this is a model, not a portrait.
  vec3 coat = uCloth[int(fract(iLook.y * 91.7) * ${CLOTHS}.0)] * (0.85 + other * 0.3);
  vec3 trousers = uCloth[int(fract(iLook.y * 53.1) * 3.0)] * 0.7;
  vec3 head = uCloth[3] * (0.8 + fract(iLook.y * 17.9) * 0.35);
  vec3 worn = position.y > ${NECK} ? head : position.y < ${LAP} ? trousers : coat;
  vColour = iLook.x > 2.5 ? uMine : worn;
  vWorld = world;
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
}`;

export function createPeople(light: Light, shared: { uPixels: { value: number }; uTime: { value: number } }) {
  const mine = new Color();
  const cloth = PALETTES.dark.cloth.map(() => new Color());
  const geometry = instanced(figureGeometry());
  const mesh = new Mesh(
    geometry,
    new ShaderMaterial({ vertexShader: VERTEX, fragmentShader: PLAIN_FRAGMENT, uniforms: { ...light.uniforms, ...shared, uCloth: { value: cloth }, uMine: { value: mine } } }),
  );
  mesh.frustumCulled = false;
  mesh.visible = false;

  return {
    mesh,
    apply(p: Palette) {
      cloth.forEach((c, i) => c.set(p.cloth[i]));
      mine.set(p.seat.mine);
    },
    update(seats: SeatArrays) {
      const seated: number[] = [];
      for (let i = 0; i < POOL; i++) if (seats.iKind[i * 3] === SEAT.taken || seats.iKind[i * 3] === SEAT.mine) seated.push(i);
      const place = new Float32Array(seated.length * 4);
      const look = new Float32Array(seated.length * 3);
      seated.forEach((seat, i) => {
        place.set(seats.iPlace.subarray(seat * 4, seat * 4 + 4), i * 4);
        look.set([seats.iKind[seat * 3], seats.iKind[seat * 3 + 2] / 255, seats.iSince[seat]], i * 3);
      });
      // New buffers for a new crowd: letting go of the old ones is what frees them on the card.
      geometry.dispose();
      geometry.setAttribute("iPlace", new InstancedBufferAttribute(place, 4));
      geometry.setAttribute("iLook", new InstancedBufferAttribute(look, 3));
      geometry.instanceCount = seated.length;
      mesh.visible = seated.length > 0;
    },
  };
}
