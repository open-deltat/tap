import { AdditiveBlending, BufferAttribute, BufferGeometry, Color, DoubleSide, Mesh, Points, ShaderMaterial } from "three";
import { lampPlaces, roofFrameGeometry, roofSkinGeometry } from "./building";
import { LIGHT, type Light } from "./light";
import type { Palette } from "./palette";
import { OPENING } from "./shell";
import { solidMesh } from "./solids";

// Clear foil on a lattice of steel, with the floodlights along its inner edge. From above it is almost
// clear, so the seats below it can be read and tapped; from a seat it closes overhead. Near a stand
// it makes way for the camera altogether.

const GLASS_VERTEX = /* glsl */ `
varying vec3 vWorld;
void main() {
  vWorld = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const GLASS_FRAGMENT = /* glsl */ `
${LIGHT}
uniform vec3 uColour;
uniform float uGlass;
varying vec3 vWorld;
void main() {
  // Glass mirrors more the flatter one looks at it.
  float flatness = 1.0 - abs(normalize(cameraPosition - vWorld).y);
  // The floodlights along the inner edge light it from there.
  float lamplight = 1.0 - smoothstep(0.0, 34.0, depthOf(vWorld.xz) - ${OPENING.depth.toFixed(1)});
  gl_FragColor = vec4(uColour, uGlass * (0.3 + 0.7 * flatness * flatness) * mix(0.45, 1.5, lamplight));
  #include <colorspace_fragment>
}`;

const LAMP_VERTEX = /* glsl */ `
uniform float uPixels, uSize;
void main() {
  vec4 at = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = clamp(uPixels * 9.0 * uSize / -at.z, 4.0, 200.0);
  gl_Position = projectionMatrix * at;
  // Drawn as if a little nearer, so the ring the lamp hangs on doesn't cut its glow off.
  vec4 nearer = projectionMatrix * (at + vec4(0.0, 0.0, 4.0, 0.0));
  if (nearer.w > 0.0) gl_Position.z = nearer.z / nearer.w * gl_Position.w;
}`;

const LAMP_FRAGMENT = /* glsl */ `
uniform vec3 uColour;
uniform float uFade;
void main() {
  float d = length(gl_PointCoord - 0.5) * 2.0;
  float light = smoothstep(0.17, 0.06, d) + pow(max(1.0 - d, 0.0), 3.0) * 0.5;
  gl_FragColor = vec4(uColour, light * uFade);
  #include <colorspace_fragment>
}`;

export function createRoof(light: Light, shared: { uPixels: { value: number } }) {
  const [fade, glass, size] = [{ value: 1 }, { value: 0 }, { value: 1 }];
  const [membrane, lamp] = [new Color(), new Color()];

  const frame = solidMesh(roofFrameGeometry(), light, fade);
  const skin = new Mesh(
    roofSkinGeometry(),
    new ShaderMaterial({ vertexShader: GLASS_VERTEX, fragmentShader: GLASS_FRAGMENT, uniforms: { ...light.uniforms, uColour: { value: membrane }, uGlass: glass }, transparent: true, depthWrite: false, side: DoubleSide }),
  );
  const places = new BufferGeometry();
  places.setAttribute("position", new BufferAttribute(new Float32Array(lampPlaces().flatMap((p) => [p.x, p.y, p.z])), 3));
  const lamps = new Points(
    places,
    new ShaderMaterial({ vertexShader: LAMP_VERTEX, fragmentShader: LAMP_FRAGMENT, uniforms: { uColour: { value: lamp }, uFade: fade, uPixels: shared.uPixels, uSize: size }, transparent: true, depthWrite: false, blending: AdditiveBlending }),
  );
  const objects = [frame, skin, lamps];
  objects.forEach((o, i) => {
    o.renderOrder = 3 + i;
    o.frustumCulled = false;
  });

  return {
    objects,
    /** `seen` 0 to 1 for the whole roof, `closed` 0 to 1 for the glass alone. */
    show(seen: number, closed: number) {
      fade.value = seen;
      glass.value = seen * (0.24 + closed * 0.14);
      for (const o of objects) o.visible = seen > 0.01;
    },
    apply(p: Palette) {
      membrane.set(p.membrane);
      lamp.set(p.lamp);
      size.value = p.lampSize;
    },
  };
}
