import { BufferAttribute, BufferGeometry, CapsuleGeometry, ExtrudeGeometry, InstancedBufferGeometry, LatheGeometry, Shape, SphereGeometry, Vector2 } from "three";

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

/** Shoulders down to the seat, as radius and height. */
const BODY = [[0.15, 0.46], [0.172, 0.66], [0.205, 0.86], [0.19, 0.96], [0.115, 1.03], [0.05, 1.07]] as const;

/**
 * Somebody seated, as calm as a chess piece: shoulders, a lap and a head, no limbs. Few corners on
 * purpose: there can be tens of thousands of these.
 */
export function figureGeometry(): BufferGeometry {
  const body = new LatheGeometry(BODY.map(([r, y]) => new Vector2(r, y)), 10);
  body.scale(1, 1, 0.62);
  body.translate(0, 0, 0.05);
  const lap = new CapsuleGeometry(0.085, 0.17, 2, 7);
  lap.rotateZ(Math.PI / 2);
  lap.scale(1, 1, 2.4);
  lap.translate(0, 0.52, -0.12);
  const head = new SphereGeometry(0.1, 9, 7);
  head.scale(0.92, 1.14, 1);
  head.translate(0, 1.19, 0.03);
  return merge([body, lap, head]);
}

export function instanced(base: BufferGeometry): InstancedBufferGeometry {
  const g = new InstancedBufferGeometry();
  g.index = base.index;
  for (const [name, attribute] of Object.entries(base.attributes)) g.setAttribute(name, attribute);
  g.instanceCount = 0;
  return g;
}
