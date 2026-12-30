import { expect, test } from "bun:test";
import { typedNumber } from "./typed-number";

test.each([
  ["2,5", 2.5],
  ["2.5", 2.5],
  [" 12 ", 12],
  ["-3", -3],
  ["0,125", 0.125],
  ["5,", 5],
  [",5", 0.5],
  ["0", 0],
])("%p is %p", (text, number) => {
  expect(typedNumber(text)).toBe(number);
});

test.each(["", " ", ",", "1.000", "1,000", "1.000,50", "1,2,3", "three", "2 5"])("%p is no number", (text) => {
  expect(typedNumber(text)).toBeNaN();
});
