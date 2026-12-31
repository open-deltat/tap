import { BufferAttribute, BufferGeometry, Color, DoubleSide, Mesh, PlaneGeometry, ShaderMaterial } from "three";
import { OUTER_DEPTH } from "../bowl";
import { evenly, locate, pointAt } from "../oval";
import { LIGHT, type Light } from "./light";
import type { Palette } from "./palette";

// The pitch, with its lines drawn as distances in metres so they are sharp from any height, and the
// square around the stadium, which fades into the page.

const PITCH_VERTEX = /* glsl */ `
varying vec2 vAt;
void main() {
  vAt = position.xy;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const PITCH_FRAGMENT = /* glsl */ `
${LIGHT}
uniform vec3 uGrassA, uGrassB, uApron, uLine;
varying vec2 vAt;

float box(vec2 p, vec2 size) { vec2 d = abs(p) - size; return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0); }
float stroke(float d) { float w = fwidth(d); return 1.0 - smoothstep(0.07 - w * 0.5, 0.07 + w, abs(d)); }
float spot(float d) { return 1.0 - smoothstep(0.18, 0.28, d); }

void main() {
  vec2 p = vAt;
  vec2 q = abs(p);
  float inside = 1.0 - smoothstep(-0.1, 0.1, box(p, vec2(50.5, 32.0)) - 5.0);
  float band = abs(fract(p.x / 10.5) * 2.0 - 1.0) - 0.5;
  float stripe = clamp(band / max(fwidth(p.x) / 2.6, 0.02) + 0.5, 0.0, 1.0);
  float blades = fract(sin(dot(floor(p * 14.0), vec2(41.3, 289.1))) * 43758.5) - 0.5;
  float close = 1.0 - smoothstep(0.0, 0.08, fwidth(p.x));
  vec3 grass = mix(uApron, mix(uGrassA, uGrassB, stripe), inside) * (1.0 + blades * 0.14 * close);

  float lines = stroke(box(p, vec2(52.5, 34.0)));
  lines = max(lines, stroke(p.x) * step(q.y, 34.0));
  lines = max(lines, stroke(length(p) - 9.15));
  lines = max(lines, spot(length(p)));
  vec2 g = vec2(q.x - 52.5, p.y);
  float arc = length(g + vec2(11.0, 0.0));
  lines = max(lines, stroke(box(g + vec2(8.25, 0.0), vec2(8.25, 20.16))));
  lines = max(lines, stroke(box(g + vec2(2.75, 0.0), vec2(2.75, 9.16))));
  lines = max(lines, spot(arc));
  lines = max(lines, stroke(arc - 9.15) * step(g.x, -16.5));
  lines = max(lines, stroke(length(q - vec2(52.5, 34.0)) - 1.0) * step(q.x, 52.5) * step(q.y, 34.0));

  vec3 at = vec3(p.x, 0.0, p.y), up = vec3(0.0, 1.0, 0.0);
  gl_FragColor = vec4(grain(mix(lit(grass, up, at), lit(uLine, up, at), lines * 0.85)), 1.0);
  #include <colorspace_fragment>
}`;

const PLAZA_VERTEX = /* glsl */ `
attribute vec2 aAway;
varying vec2 vAway;
void main() {
  vAway = aAway;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const PLAZA_FRAGMENT = /* glsl */ `
${LIGHT}
uniform vec3 uPlaza, uPlazaGlow;
uniform float uShadow, uSpill;
varying vec2 vAway;
void main() {
  float away = vAway.x;
  float fade = 1.0 - smoothstep(0.0, 74.0, away);
  float dark = max(exp(-away / 7.0) * 0.7, vAway.y) * uShadow;
  vec3 c = lit(uPlaza, vec3(0.0, 1.0, 0.0), vec3(260.0, 50.0, 0.0)) * (1.0 - dark);
  c += uPlazaGlow * uSpill * exp(-away / 11.0);
  gl_FragColor = vec4(grain(c), max(fade * fade, dark * (1.0 - smoothstep(40.0, 108.0, away))));
  #include <colorspace_fragment>
}`;

const RINGS = [-1, 2, 5, 9, 14, 20, 28, 38, 50, 64, 80, 100, 124];
const AROUND = 120;
/** How far, and which way, the low sun throws the building's shadow, in metres. */
const SHADOW = { x: 66, z: -70 };

function plazaGeometry(): BufferGeometry {
  const positions: number[] = [];
  const away: number[] = [];
  const indices: number[] = [];
  const round = evenly(AROUND, OUTER_DEPTH);
  RINGS.forEach((ring, r) => {
    for (let i = 0; i <= AROUND; i++) {
      const { x, z } = pointAt(round[i], OUTER_DEPTH + ring);
      // In shadow if the building stands anywhere on the way towards the sun.
      const covered = [0.15, 0.35, 0.55, 0.75, 1].filter((k) => locate(x - SHADOW.x * k, z - SHADOW.z * k).depth < OUTER_DEPTH).length;
      positions.push(x, -0.05, z);
      away.push(Math.max(0, ring), covered / 5);
      if (r > 0 && i > 0) {
        const [a, b] = [r * (AROUND + 1) + i, (r - 1) * (AROUND + 1) + i];
        indices.push(a - 1, a, b, a - 1, b, b - 1);
      }
    }
  });
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
  g.setAttribute("aAway", new BufferAttribute(new Float32Array(away), 2));
  g.setIndex(indices);
  return g;
}

export interface Ground {
  meshes: Mesh[];
  apply(p: Palette): void;
}

export function createGround(light: Light): Ground {
  const [grassA, grassB, apron, line, plaza, glow] = Array.from({ length: 6 }, () => new Color());
  const [shadow, spill] = [{ value: 0 }, { value: 0 }];

  const pitch = new Mesh(
    new PlaneGeometry(124, 87),
    new ShaderMaterial({
      vertexShader: PITCH_VERTEX,
      fragmentShader: PITCH_FRAGMENT,
      uniforms: { ...light.uniforms, uGrassA: { value: grassA }, uGrassB: { value: grassB }, uApron: { value: apron }, uLine: { value: line } },
    }),
  );
  pitch.rotation.x = -Math.PI / 2;
  const square = new Mesh(
    plazaGeometry(),
    new ShaderMaterial({
      vertexShader: PLAZA_VERTEX,
      fragmentShader: PLAZA_FRAGMENT,
      uniforms: { ...light.uniforms, uPlaza: { value: plaza }, uPlazaGlow: { value: glow }, uShadow: shadow, uSpill: spill },
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
    }),
  );
  square.renderOrder = -1;

  return {
    meshes: [pitch, square],
    apply(p) {
      grassA.set(p.grass[0]);
      grassB.set(p.grass[1]);
      apron.set(p.apron);
      line.set(p.line);
      plaza.set(p.plaza);
      glow.set(p.plazaGlow);
      shadow.value = p.shadow;
      spill.value = p.shadow > 0 ? 0 : 0.16;
    },
  };
}
