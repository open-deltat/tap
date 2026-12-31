import { expect, test } from "bun:test";
import { findTyped } from "../find-typed";

const TIMES = ["00:00", "01:00", "09:00", "09:30", "10:00", "17:45", "19:30", "20:00"];
const typed = (text: string, labels = TIMES) => labels[findTyped(labels, text)];

test("times are found the way people type them", () => {
  expect(["9", "930", "09:3", "9:30", "1745", "17", "1", "10", "2", "0"].map((t) => typed(t))).toEqual([
    "09:00", "09:30", "09:30", "09:30", "17:45", "17:45", "01:00", "10:00", "20:00", "00:00",
  ]);
});

test("words are found by how they begin, whatever their case", () => {
  const words = ["Short text", "Number", "Phone number"];
  expect([typed("ph", words), typed("NU", words), typed("text", words), typed("", words)]).toEqual(["Phone number", "Number", undefined, undefined]);
});

test("lengths are found by their number", () => {
  const lengths = ["15 minutes", "30 minutes", "90 minutes", "150 minutes"];
  expect([typed("9", lengths), typed("15", lengths), typed("150", lengths)]).toEqual(["90 minutes", "15 minutes", "150 minutes"]);
});
