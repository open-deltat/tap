import { Color, InstancedBufferAttribute, Mesh, ShaderMaterial } from "three";
import { SEAT } from "../seat-states";
import type { Light } from "./light";
import type { Palette } from "./palette";
import { PLAIN_FRAGMENT, POOL, type SeatArrays } from "./seats";
import { figureGeometry, HIPS, instanced, NECK } from "./shapes";

// Whoever has booked a seat sits on it: small plain figures, like the ones in an architect's model.
// That a seat is taken shows by somebody being there, not by a colour.

const VERTEX = /* glsl */ `
attribute vec4 iPlace;
attribute vec3 iLook;
uniform vec3 uTaken, uMine;
uniform float uPixels, uTime;
varying vec3 vColour, vNormal, vWorld;
void main() {
  // Too small to be a figure, a person is the speck their seat is drawn as.
  float near = step(3.0, uPixels * 0.5 / distance(cameraPosition, iPlace.xyz));
  float age = clamp((uTime - iLook.z) / 0.45, 0.0, 1.0);
  vec3 p = position * vec3(1.0, 0.94 + iLook.y * 0.12, 1.0) * near * (1.0 - pow(1.0 - age, 3.0));
  float c = cos(iPlace.w), s = sin(iPlace.w);
  vec3 world = iPlace.xyz + vec3(p.z * c + p.x * s, p.y, p.z * s - p.x * c);
  vNormal = vec3(normal.z * c + normal.x * s, normal.y, normal.z * s - normal.x * c);
  vec3 cloth = uTaken * (0.45 + iLook.y * 0.95);
  float legs = position.y < ${HIPS} && position.z < 0.02 ? 0.5 : 1.0;
  vColour = iLook.x > 2.5 ? uMine : position.y > ${NECK} ? uTaken * 1.35 : cloth * legs;
  vWorld = world;
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
}`;

export function createPeople(light: Light, shared: { uPixels: { value: number }; uTime: { value: number } }) {
  const [taken, mine] = [new Color(), new Color()];
  const geometry = instanced(figureGeometry());
  const mesh = new Mesh(
    geometry,
    new ShaderMaterial({ vertexShader: VERTEX, fragmentShader: PLAIN_FRAGMENT, uniforms: { ...light.uniforms, ...shared, uTaken: { value: taken }, uMine: { value: mine } } }),
  );
  mesh.frustumCulled = false;
  mesh.visible = false;

  return {
    mesh,
    apply(p: Palette) {
      taken.set(p.seat.taken);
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
