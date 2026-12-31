import { BufferAttribute, BufferGeometry, CapsuleGeometry, ExtrudeGeometry, InstancedBufferGeometry, Shape, SphereGeometry } from "three";

// The two small things there are many of: a folding seat and somebody sitting on it. Both face the
// pitch along -z and stand on their step at y = 0.

function panel(width: number, height: number, radius: number, thick: number): ExtrudeGeometry {
  const [w, h] = [width / 2, height];
  const s = new Shape();
  s.moveTo(-w + radius, 0).lineTo(w - radius, 0).quadraticCurveTo(w, 0, w, radius);
  s.lineTo(w, h - radius).quadraticCurveTo(w, h, w - radius, h);
  s.lineTo(-w + radius, h).quadraticCurveTo(-w, h, -w, h - radius);
  s.lineTo(-w, radius).quadraticCurveTo(-w, 0, -w + radius, 0);
  return new ExtrudeGeometry(s, { depth: thick, bevelEnabled: true, bevelSize: 0.012, bevelThickness: 0.012, bevelSegments: 1, curveSegments: 3 });
}

function merge(parts: BufferGeometry[]): BufferGeometry {
  const flat = parts.map((p) => (p.index ? p.toNonIndexed() : p));
  const merged = new BufferGeometry();
  for (const name of ["position", "normal"]) {
    const arrays = flat.map((p) => p.getAttribute(name).array);
    const joined = new Float32Array(arrays.reduce((n, a) => n + a.length, 0));
    let at = 0;
    for (const a of arrays) {
      joined.set(a, at);
      at += a.length;
    }
    merged.setAttribute(name, new BufferAttribute(joined, 3));
  }
  for (const p of [...parts, ...flat]) p.dispose();
  return merged;
}

/** Pan, back, and the bracket that holds them on the step. */
export function chairGeometry(): BufferGeometry {
  const pan = panel(0.42, 0.4, 0.09, 0.035);
  pan.rotateX(Math.PI / 2 - 0.08);
  pan.translate(0, 0.44, -0.25);
  const back = panel(0.42, 0.42, 0.1, 0.03);
  back.rotateX(0.2);
  back.translate(0, 0.44, 0.13);
  const foot = panel(0.07, 0.42, 0.02, 0.12);
  foot.translate(0, 0, 0.02);
  return merge([pan, back, foot]);
}

/** Above this height is the head, below the other one the legs. */
export const NECK = 1.055;
export const HIPS = 0.6;

/** Few corners on purpose: there can be tens of thousands of these. */
export function figureGeometry(): BufferGeometry {
  const body = new CapsuleGeometry(0.17, 0.26, 3, 9);
  // Shoulders wider than hips.
  const at = body.getAttribute("position");
  for (let i = 0; i < at.count; i++) at.setX(i, at.getX(i) * (1.12 + at.getY(i) * 0.55));
  body.scale(1, 1, 0.68);
  body.rotateX(0.1);
  body.translate(0, 0.76, 0.05);
  const legs = [-0.09, 0.09].flatMap((x) => {
    const thigh = new CapsuleGeometry(0.078, 0.32, 1, 6);
    thigh.rotateX(Math.PI / 2);
    thigh.translate(x, 0.53, -0.16);
    const shin = new CapsuleGeometry(0.06, 0.36, 1, 5);
    shin.translate(x, 0.27, -0.36);
    return [thigh, shin];
  });
  const head = new SphereGeometry(0.105, 9, 7);
  head.scale(0.92, 1.15, 1);
  head.translate(0, 1.17, 0);
  return merge([body, ...legs, head]);
}

export function instanced(base: BufferGeometry): InstancedBufferGeometry {
  const g = new InstancedBufferGeometry();
  g.index = base.index;
  for (const [name, attribute] of Object.entries(base.attributes)) g.setAttribute(name, attribute);
  g.instanceCount = 0;
  return g;
}
