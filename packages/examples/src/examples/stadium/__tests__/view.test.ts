import { describe, expect, test } from "bun:test";
import { OUTER_DEPTH, SECTIONS, surfaceHeight } from "../bowl";
import { locate, pointAt } from "../oval";
import { ASKEW, blendPose, clearOfStands, flight, lookAround, move, orbitPose, seatEye, seatPose, sectionView, standInView, turn, wholeView, zoom } from "../view";

const DESKTOP = { width: 1184, height: 836, top: 180, bottom: 90 };
const PHONE = { width: 390, height: 780, top: 200, bottom: 90 };

describe("the camera", () => {
  test("the whole stadium fits, and a phone sees it from its narrow end", () => {
    const [wide, tall] = [wholeView(DESKTOP), wholeView(PHONE)];
    expect(wide.distance).toBeLessThan(700);
    expect(tall.distance).toBeGreaterThan(wide.distance);
    expect(Math.abs(Math.cos(tall.azimuth))).toBeGreaterThan(0.9);
  });

  test("a flight to a stand ends in front of it, clear of every other stand", () => {
    for (const section of SECTIONS) {
      const to = sectionView(section, DESKTOP);
      const { eye } = orbitPose(to);
      expect(locate(eye.x, eye.z).depth).toBeLessThan(locate(to.target.x, to.target.z).depth);
      for (let k = 0; k <= 1; k += 0.1) {
        const { eye: way } = orbitPose(clearOfStands(flight(wholeView(DESKTOP), to, k)));
        const depth = locate(way.x, way.z).depth;
        expect(way.y > surfaceHeight(Math.min(depth, OUTER_DEPTH - 0.1)) + 2 || depth > OUTER_DEPTH + 3).toBe(true);
      }
      expect(standInView(to)?.index).toBe(section.index);
    }
  });

  test("a drag to the right goes right in the picture", () => {
    const start = sectionView(SECTIONS[3], DESKTOP);
    const step = move(start, 2, 0);
    const right = { x: Math.sin(start.azimuth), z: -Math.cos(start.azimuth) };
    expect((step.target.x - start.target.x) * right.x + (step.target.z - start.target.z) * right.z).toBeCloseTo(2, 0);
  });

  test("the button to the right stays in its row all the way round, still facing the stand", () => {
    const start = sectionView(SECTIONS[3], DESKTOP);
    let o = start;
    for (let i = 0; i < 400; i++) {
      o = move(o, 4, 0, true);
      const { theta, depth } = locate(o.target.x, o.target.z);
      expect(Math.cos(o.azimuth - theta)).toBeCloseTo(-Math.cos(ASKEW), 2);
      expect(depth).toBeCloseTo(locate(start.target.x, start.target.z).depth, 1);
    }
  });

  test("moving up goes up the steps and stops at the last row", () => {
    let o = sectionView(SECTIONS[3], DESKTOP);
    const from = o.target.y;
    for (let i = 0; i < 100; i++) o = move(o, 0, 2, true);
    expect(o.target.y).toBeGreaterThan(from + 15);
    expect(locate(o.target.x, o.target.z).depth).toBeLessThan(OUTER_DEPTH);
  });

  test("zooming in goes to the point, zooming out ends in the middle", () => {
    const whole = wholeView(DESKTOP);
    const point = { ...pointAt(1, 20), y: 10 };
    let o = whole;
    for (let i = 0; i < 40; i++) o = zoom(o, 0.8, whole, point);
    expect(Math.hypot(o.target.x - point.x, o.target.z - point.z)).toBeLessThan(3);
    for (let i = 0; i < 40; i++) o = zoom(o, 1.25, whole);
    expect(Math.hypot(o.target.x - whole.target.x, o.target.z - whole.target.z)).toBeLessThan(1);
    expect(Math.hypot(whole.target.x, whole.target.z)).toBeLessThan(20);
  });

  test("turning never goes under the ground or over the top", () => {
    expect(turn(wholeView(DESKTOP), 0, -9).elevation).toBeGreaterThan(0);
    expect(turn(wholeView(DESKTOP), 0, 9).elevation).toBeLessThan(Math.PI / 2);
  });

  test("from a seat one looks at the pitch, and can't turn to the wall behind", () => {
    for (const section of SECTIONS) {
      const { eye, look } = seatEye(section, 0);
      const pose = seatPose(eye, look);
      expect(pose.look.x * -eye.x + pose.look.z * -eye.z).toBeGreaterThan(0);
      expect(Math.abs(lookAround(look, look, 9, 0).yaw - look.yaw)).toBeLessThan(1.51);
    }
  });

  test("a move between two poses begins at one and ends at the other", () => {
    const from = orbitPose(sectionView(SECTIONS[9], DESKTOP));
    const { eye, look } = seatEye(SECTIONS[9], 100);
    const to = seatPose(eye, look);
    for (const [k, pose] of [[0, from], [1, to]] as const) {
      const at = blendPose(from, to, k);
      expect(at.eye.y).toBeCloseTo(pose.eye.y, 6);
      expect(at.look.x).toBeCloseTo(pose.look.x, 6);
      expect(at.look.y).toBeCloseTo(pose.look.y, 6);
    }
  });
});
