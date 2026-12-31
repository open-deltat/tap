import { SECTIONS } from "../bowl";
import { SEAT } from "../seat-states";
import { boxGeometry } from "./building";
import type { Light } from "./light";
import { solidMesh } from "./solids";

/** The premium boxes: lit glass rooms that go dark once somebody has them. */
export function createBoxes(light: Light) {
  const boxes = SECTIONS.filter((s) => s.isBox).map((section) => {
    const [lit, dark] = [false, true].map((taken) => solidMesh(boxGeometry(section, taken), light));
    dark.visible = false;
    return { section, lit, dark };
  });
  return {
    meshes: boxes.flatMap((b) => [b.lit, b.dark]),
    update(states: Uint8Array) {
      for (const { section, lit, dark } of boxes) {
        dark.visible = states[section.firstSeat] === SEAT.taken;
        lit.visible = !dark.visible;
      }
    },
  };
}
