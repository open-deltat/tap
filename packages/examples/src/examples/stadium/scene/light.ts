import { Color, Vector3 } from "three";
import { OUTER_DEPTH } from "../bowl";
import { CORNER } from "../oval";
import { MATTERS, type Palette } from "./palette";
import { EAVES, OPENING } from "./shell";

// One light for everything in the scene, worked out in the shader instead of by three's lamps and
// shadow maps: the sky, a low sun, and the floodlights as one wide lamp over the pitch. It costs the
// same for one seat as for all of them.

export const LIGHT = /* glsl */ `
uniform vec3 uSky, uBounce, uSun, uSunDir, uFlood;

// How far outside the bowl's inner edge a point lies, as in oval.ts but with straight sides.
float depthOf(vec2 p) { return length(max(abs(p) - vec2(${CORNER.x.toFixed(2)}, ${CORNER.z.toFixed(2)}), 0.0)) - ${CORNER.radius.toFixed(2)}; }

bool outside(vec3 p) { return depthOf(p.xz) > ${(OUTER_DEPTH + 0.5).toFixed(1)}; }

// Follow the sun up to the roof: it comes in through the opening, and softened through the foil.
float sunlight(vec3 p) {
  if (p.y > ${EAVES.y.toFixed(1)} || outside(p)) return 1.0;
  vec2 above = p.xz + uSunDir.xz * (${OPENING.y.toFixed(1)} - p.y) / uSunDir.y;
  return mix(1.0, 0.45, smoothstep(-4.0, 4.0, depthOf(above) - ${OPENING.depth.toFixed(1)}));
}

vec3 lit(vec3 base, vec3 n, vec3 p) {
  vec3 light = mix(uBounce, uSky, n.y * 0.5 + 0.5);
  light += uSun * max(dot(n, uSunDir), 0.0) * sunlight(p);
  // The floodlights are aimed at the pitch: brightest there, fading up the stands.
  vec3 toLamps = vec3(p.x * 0.35, 54.0, p.z * 0.35) - p;
  float aimed = mix(1.0, 0.3, smoothstep(0.0, 78.0, length(max(abs(p.xz) - vec2(48.0, 30.0), 0.0))));
  // A little light wraps round, so a seat's back is never black.
  light += uFlood * aimed * max((dot(n, normalize(toLamps)) + 0.25) / 1.25, 0.0);
  // The outer skin darkens towards the ground it stands on.
  if (outside(p)) light *= mix(0.45, 1.0, smoothstep(0.0, 42.0, p.y));
  return base * light;
}

// Breaks up the bands that a dark, slow gradient shows on eight-bit screens.
vec3 grain(vec3 c) {
  return c + (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0;
}
`;

export type Uniforms = Record<string, { value: unknown }>;

export interface Light {
  /** Spread into every material, which then share these values. */
  uniforms: Uniforms;
  matter: Uniforms;
  apply(p: Palette): void;
}

export function createLight(): Light {
  const [sky, bounce, sun, flood] = [new Color(), new Color(), new Color(), new Color()];
  const colours = MATTERS.map(() => new Color());
  const glows = MATTERS.map(() => 0);
  return {
    uniforms: {
      uSky: { value: sky },
      uBounce: { value: bounce },
      uSun: { value: sun },
      uSunDir: { value: new Vector3(-0.5, 0.62, 0.6).normalize() },
      uFlood: { value: flood },
    },
    matter: { uMatter: { value: colours }, uGlow: { value: glows } },
    apply(p) {
      sky.set(p.sky);
      bounce.set(p.bounce);
      sun.set(p.sun).multiplyScalar(p.sunPower);
      flood.set(p.flood).multiplyScalar(p.floodPower);
      MATTERS.forEach((m, i) => {
        colours[i].set(p.matter[m].colour);
        glows[i] = p.matter[m].glow;
      });
    },
  };
}
