import { BufferAttribute, BufferGeometry, DoubleSide, Mesh, ShaderMaterial } from "three";
import { BOX_HEIGHT, BOX_RING, PROFILE } from "../bowl";
import type { Vec3 } from "../pick";
import { LIGHT, type Light } from "./light";
import { MATTERS, type Matter } from "./palette";

// Collects flat faces and turns them into one mesh, so the whole building is a single draw call.

export interface Faces {
  quad(a: Vec3, b: Vec3, c: Vec3, d: Vec3, matter: Matter): void;
  /** A beam between two points: `across` is half its width, `deep` half its height. */
  beam(a: Vec3, b: Vec3, across: number, deep: number, matter: Matter, deepAtB?: number): void;
  build(): BufferGeometry;
}

const sub = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const cross = (a: Vec3, b: Vec3): Vec3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
const unit = (v: Vec3): Vec3 => {
  const l = Math.hypot(v.x, v.y, v.z) || 1;
  return { x: v.x / l, y: v.y / l, z: v.z / l };
};
const add = (a: Vec3, b: Vec3, k: number): Vec3 => ({ x: a.x + b.x * k, y: a.y + b.y * k, z: a.z + b.z * k });

export function createFaces(): Faces {
  const positions: number[] = [];
  const normals: number[] = [];
  const matters: number[] = [];
  const indices: number[] = [];

  const quad: Faces["quad"] = (a, b, c, d, matter) => {
    const n = unit(cross(sub(b, a), sub(d, a)));
    const first = positions.length / 3;
    for (const p of [a, b, c, d]) {
      positions.push(p.x, p.y, p.z);
      normals.push(n.x, n.y, n.z);
      matters.push(MATTERS.indexOf(matter));
    }
    indices.push(first, first + 1, first + 2, first, first + 2, first + 3);
  };

  return {
    quad,
    beam(a, b, across, deep, matter, deepAtB = deep) {
      const along = unit(sub(b, a));
      const side = unit(cross(along, Math.abs(along.y) > 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 }));
      const up = cross(side, along);
      const corners = (p: Vec3, h: number) =>
        [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([s, u]) => add(add(p, side, s * across), up, u * h));
      const [from, to] = [corners(a, deep), corners(b, deepAtB)];
      for (let i = 0; i < 4; i++) {
        const j = (i + 1) % 4;
        quad(from[j], from[i], to[i], to[j], matter);
      }
      quad(from[0], from[1], from[2], from[3], matter);
      quad(to[3], to[2], to[1], to[0], matter);
    },
    build() {
      const g = new BufferGeometry();
      g.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
      g.setAttribute("normal", new BufferAttribute(new Float32Array(normals), 3));
      g.setAttribute("aMatter", new BufferAttribute(new Float32Array(matters), 1));
      g.setIndex(new BufferAttribute(new Uint32Array(indices), 1));
      return g;
    },
  };
}

const VERTEX = /* glsl */ `
attribute float aMatter;
uniform vec3 uMatter[${MATTERS.length}];
uniform float uGlow[${MATTERS.length}];
varying vec3 vBase, vNormal, vWorld;
varying float vGlow, vWindow, vLounge;
void main() {
  int m = int(aMatter + 0.5);
  vWindow = m == ${MATTERS.indexOf("window")} ? 1.0 : 0.0;
  vLounge = m == ${MATTERS.indexOf("box")} || m == ${MATTERS.indexOf("boxTaken")} ? 1.0 : 0.0;
  vBase = uMatter[m];
  vGlow = uGlow[m];
  vNormal = normal;
  vWorld = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const FRAGMENT = /* glsl */ `
${LIGHT}
uniform float uFade;
varying vec3 vBase, vNormal, vWorld;
varying float vGlow, vWindow, vLounge;

// Rooms behind the outer skin: some lit, some dim, brighter towards their ceilings.
float rooms() {
  vec2 room = vec2(atan(vWorld.z, vWorld.x) * 38.0, (vWorld.y - 1.0) / 8.6);
  float lamp = fract(sin(dot(floor(room), vec2(12.9898, 78.233))) * 43758.5453);
  return mix(0.18, 1.0, lamp * lamp) * mix(0.35, 1.15, fract(room.y) / 0.6);
}

/** Where a line of sight is along the room after so many metres: from the middle of a bay, and which. */
vec2 across(vec3 sight, float metres, float bay) {
  vec3 p = vWorld + sight * metres;
  float along = atan(p.z, p.x) * length(vWorld.xz) / bay;
  return vec2((fract(along) - 0.5) * bay, floor(along));
}

// The room behind a premium box's glass, found by following the line of sight to its back wall,
// ceiling or floor: it has depth from every side without being built.
float lounge() {
  const float HIGH = ${(BOX_HEIGHT - 0.3).toFixed(2)};
  vec3 sight = normalize(vWorld - cameraPosition);
  float into = max(dot(sight, normalize(vec3(vWorld.x, 0.0, vWorld.z))), 0.05);
  float from = vWorld.y - ${(PROFILE[BOX_RING].height - 0.1).toFixed(2)};
  float reach = min(3.2 / into, (sight.y > 0.0 ? HIGH - from : from) / max(abs(sight.y), 0.001));
  float high = from + sight.y * reach;
  float deep = into * reach;

  // What stands in the room, nearest first: a row of armchairs, then lamps hanging over the bar.
  vec2 chair = across(sight, 1.1 / into, 1.3);
  vec2 seat = abs(vec2(chair.x, from + sight.y * 1.1 / into - 0.45)) - vec2(0.3, 0.33);
  if (reach > 1.1 / into && length(max(seat, 0.0)) < 0.12) return 0.2 + 0.12 * smoothstep(-0.1, 0.1, seat.y);
  vec2 lamp = across(sight, 2.4 / into, 1.05);
  float hung = from + sight.y * 2.4 / into - 2.05;
  if (reach > 2.4 / into && length(vec2(lamp.x, hung)) < 0.13) return 1.9;
  if (reach > 2.4 / into && abs(lamp.x) < 0.014 && hung > 0.0) return 0.25;

  if (deep < 3.19) return high > 1.0 ? 0.62 : 0.16 + 0.1 * deep;
  vec2 wall = across(sight, reach, 0.9);
  if (high < 1.05) return 0.2 + 0.7 * smoothstep(0.05, 0.0, 1.05 - high);
  // Light falls down the back wall from every lamp; seams divide it into panels.
  float fall = 0.55 + 0.6 * exp(-2.2 * length(vec2(across(sight, reach, 1.05).x, (high - 1.9) * 0.7)));
  return fall * (1.0 - 0.45 * smoothstep(0.03, 0.01, abs(abs(wall.x) - 0.45)));
}

void main() {
  vec3 n = normalize(gl_FrontFacing ? vNormal : -vNormal);
  float glow = vWindow > 0.5 ? vGlow * rooms() : vLounge > 0.5 ? vGlow * lounge() : vGlow;
  vec3 c = lit(vBase, n, vWorld) * (1.0 - vGlow) * (1.0 - vLounge * 0.75) + vBase * glow * 1.6;
  gl_FragColor = vec4(grain(c), uFade);
  #include <colorspace_fragment>
}`;

/** `fade` is shared by reference: whoever holds it lets the mesh disappear. */
export function solidMesh(geometry: BufferGeometry, light: Light, fade?: { value: number }): Mesh<BufferGeometry, ShaderMaterial> {
  const material = new ShaderMaterial({
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    uniforms: { ...light.uniforms, ...light.matter, uFade: fade ?? { value: 1 } },
    side: DoubleSide,
    transparent: fade !== undefined,
  });
  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  return mesh;
}
