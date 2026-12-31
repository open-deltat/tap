import { Box3, Color, InstancedBufferAttribute, Mesh, ShaderMaterial, Sphere, Vector3 } from "three";
import { SECTIONS } from "../bowl";
import { SEAT } from "../seat-states";
import type { Light } from "./light";
import { PALETTES, type Palette } from "./palette";
import { PLAIN_FRAGMENT, type SeatArrays } from "./seats";
import { figureGeometry, instanced, LAP, NECK, simpleFigureGeometry } from "./shapes";

// Whoever has booked a seat sits on it: small plain figures, like the ones in an architect's model.
// That a seat is taken shows by somebody being there, not by a colour.

const CLOTHS = PALETTES.dark.cloth.length;
/** Half a metre in pixels of the screen: below the first nobody shows, below the second no arms do. */
const SEEN = 3;
const DETAILED = 16;

const VERTEX = /* glsl */ `
attribute vec4 iPlace;
attribute vec3 iLook;
uniform vec3 uCloth[${CLOTHS}], uMine;
uniform float uPixels, uTime;
varying vec3 vColour, vNormal, vWorld;
void main() {
  // Too small to be a figure, a person is the speck their seat is drawn as.
  float near = step(${SEEN}.0, uPixels * 0.5 / distance(cameraPosition, iPlace.xyz));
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
  const material = new ShaderMaterial({ vertexShader: VERTEX, fragmentShader: PLAIN_FRAGMENT, uniforms: { ...light.uniforms, ...shared, uCloth: { value: cloth }, uMine: { value: mine } } });
  const [fine, simple] = [figureGeometry(), simpleFigureGeometry()];
  // Each stand has its people to itself, so that a stand out of the picture, or too far away for
  // anybody to show, costs nothing. They are tens of thousands: drawn all at once, a phone stutters.
  const stands = SECTIONS.filter((s) => !s.isBox).map((section) => {
    const place = new InstancedBufferAttribute(new Float32Array(section.capacity * 4), 4);
    const look = new InstancedBufferAttribute(new Float32Array(section.capacity * 3), 3);
    const around = new Sphere();
    const [close, further] = [fine, simple].map((figure) => {
      const geometry = instanced(figure);
      geometry.setAttribute("iPlace", place);
      geometry.setAttribute("iLook", look);
      geometry.boundingSphere = around;
      const mesh = new Mesh(geometry, material);
      mesh.visible = false;
      return { geometry, mesh };
    });
    return { section, place, look, around, close, further, count: 0 };
  });

  return {
    meshes: stands.flatMap((s) => [s.close.mesh, s.further.mesh]),
    apply(p: Palette) {
      cloth.forEach((c, i) => c.set(p.cloth[i]));
      mine.set(p.seat.mine);
    },
    update(seats: SeatArrays) {
      for (const stand of stands) {
        const { firstSeat: from, capacity } = stand.section;
        if (stand.around.radius < 0) surround(stand.around, seats.iPlace, from, capacity);
        let count = 0;
        for (let seat = from; seat < from + capacity; seat++) {
          if (seats.iKind[seat * 3] !== SEAT.taken && seats.iKind[seat * 3] !== SEAT.mine) continue;
          stand.place.array.set(seats.iPlace.subarray(seat * 4, seat * 4 + 4), count * 4);
          stand.look.array.set([seats.iKind[seat * 3], seats.iKind[seat * 3 + 2] / 255, seats.iSince[seat]], count * 3);
          count++;
        }
        stand.count = count;
        stand.place.needsUpdate = stand.look.needsUpdate = true;
        stand.close.geometry.instanceCount = stand.further.geometry.instanceCount = count;
      }
    },
    /** Before each picture: who is drawn, and in how much detail. */
    aim(eye: Vector3) {
      for (const { around, close, further, count } of stands) {
        // As large as the nearest person of this stand can be, counted as the shader counts it.
        const pixels = (shared.uPixels.value * 0.5) / Math.max(1, eye.distanceTo(around.center) - around.radius);
        close.mesh.visible = count > 0 && pixels >= DETAILED;
        further.mesh.visible = count > 0 && pixels >= SEEN && pixels < DETAILED;
      }
    },
  };
}

/** The smallest sphere, near enough, that everybody of a stand sits in. */
function surround(sphere: Sphere, places: Float32Array, from: number, count: number) {
  const points = Array.from({ length: count }, (_, i) => new Vector3().fromArray(places, (from + i) * 4));
  new Box3().setFromPoints(points).getCenter(sphere.center);
  sphere.radius = Math.sqrt(Math.max(...points.map((p) => p.distanceToSquared(sphere.center)))) + 1.5;
}
