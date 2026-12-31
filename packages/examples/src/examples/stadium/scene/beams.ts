import { AdditiveBlending, BufferAttribute, Color, DoubleSide, InstancedBufferAttribute, InstancedBufferGeometry, Mesh, NormalBlending, ShaderMaterial } from "three";
import type { Vec3 } from "../pick";
import type { Palette } from "./palette";

// Beams of light that say from any distance where your seats are, and where somebody has just booked.

export interface Beam {
  at: Vec3;
  /** When it lit up, for one that fades again; null for one that stays. */
  since: number | null;
}

export const BEAM_SECONDS = 2.4;

const VERTEX = /* glsl */ `
attribute vec4 iBeam;
uniform float uTime, uPixels;
varying vec2 vAt;
varying float vLight, vArrival;
void main() {
  float away = distance(cameraPosition, iBeam.xyz);
  vArrival = step(0.0, iBeam.w);
  vLight = mix(1.0, clamp(1.0 - (uTime - iBeam.w) / ${BEAM_SECONDS}, 0.0, 1.0), vArrival);
  // Up close the seat itself shows it, so the beam makes way.
  vLight *= smoothstep(45.0, 110.0, away);
  vec4 at = viewMatrix * vec4(iBeam.xyz + vec3(0.0, position.y * 26.0, 0.0), 1.0);
  at.x += position.x * max(0.3, 2.2 * away / uPixels);
  vAt = position.xy;
  gl_Position = projectionMatrix * at;
}`;

const FRAGMENT = /* glsl */ `
uniform vec3 uMine, uArrival;
varying vec2 vAt;
varying float vLight, vArrival;
void main() {
  float a = vLight * (1.0 - vAt.y) * (1.0 - abs(vAt.x) * 0.55);
  gl_FragColor = vec4(mix(uMine, uArrival, vArrival), a);
  #include <colorspace_fragment>
}`;

export function createBeams(shared: { uPixels: { value: number }; uTime: { value: number } }) {
  const [mine, arrival] = [new Color(), new Color()];
  const geometry = new InstancedBufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(new Float32Array([-1, 0, 0, 1, 0, 0, 1, 1, 0, -1, 1, 0]), 3));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  const material = new ShaderMaterial({
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    uniforms: { ...shared, uMine: { value: mine }, uArrival: { value: arrival } },
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
  });
  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 6;
  mesh.visible = false;
  return {
    mesh,
    apply(p: Palette, dark: boolean) {
      mine.set(p.seat.mine);
      arrival.set(p.arrival);
      // Added light can't be seen on a bright page, so there the beam is ink.
      material.blending = dark ? AdditiveBlending : NormalBlending;
    },
    set(beams: readonly Beam[]) {
      geometry.dispose();
      geometry.setAttribute("iBeam", new InstancedBufferAttribute(new Float32Array(beams.flatMap((b) => [b.at.x, b.at.y, b.at.z, b.since ?? -1])), 4));
      geometry.instanceCount = beams.length;
      mesh.visible = beams.length > 0;
    },
  };
}
