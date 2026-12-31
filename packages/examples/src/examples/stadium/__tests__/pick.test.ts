import { describe, expect, test } from "bun:test";
import { seatPlace, SECTIONS } from "../bowl";
import { pickStand, type Vec3 } from "../pick";
import { orbitPose, standView } from "../view";
import { locate } from "../oval";

const FRAME = { width: 1184, height: 836, top: 180, bottom: 90 };

function towards(from: Vec3, to: Vec3): Vec3 {
  const d = { x: to.x - from.x, y: to.y - from.y, z: to.z - from.z };
  const length = Math.hypot(d.x, d.y, d.z);
  return { x: d.x / length, y: d.y / length, z: d.z / length };
}

describe("tapping", () => {
  test("a seat seen from in front of its stand is the seat that is hit", () => {
    for (const section of SECTIONS.filter((s) => !s.isBox))
      for (const cell of [40, Math.floor(section.capacity / 2) + 3, section.capacity - 45]) {
        const place = seatPlace(section, cell);
        const { eye } = orbitPose(standView(locate(place.x, place.z), FRAME));
        const hit = pickStand(eye, towards(eye, { ...place, y: place.y + 0.5 }));
        expect(hit?.section.index).toBe(section.index);
        expect(hit?.cell).toBe(cell);
      }
  });

  test("a stand on the far side is hit from outside the stadium", () => {
    const eye = { x: 120, y: 260, z: 250 };
    const opposite = SECTIONS.map((s) => ({ section: s, place: seatPlace(s, Math.floor(s.capacity / 2)) })).filter(({ section, place }) => !section.isBox && place.z < 0 && place.x < 20);
    for (const { section, place } of opposite) {
      expect(pickStand(eye, towards(eye, { ...place, y: place.y + 0.45 }))?.section.index).toBe(section.index);
    }
  });

  test("a box is hit through its window", () => {
    for (const section of SECTIONS.filter((s) => s.isBox)) {
      const place = seatPlace(section, 0);
      const eye = { x: 0, y: 60, z: 0 };
      expect(pickStand(eye, towards(eye, { ...place, y: place.y + 1.5 }))?.section.index).toBe(section.index);
    }
  });

  test("the pitch, the sky and the ground outside are no stand", () => {
    expect(pickStand({ x: 0, y: 200, z: 100 }, towards({ x: 0, y: 200, z: 100 }, { x: 0, y: 0, z: 0 }))).toBeNull();
    expect(pickStand({ x: 0, y: 200, z: 0 }, { x: 0, y: 1, z: 0 })).toBeNull();
    expect(pickStand({ x: 300, y: 200, z: 0 }, towards({ x: 300, y: 200, z: 0 }, { x: 260, y: 0, z: 0 }))).toBeNull();
  });
});
