import { describe, expect, test } from "bun:test";
import { refusal } from "./calendars";

// The API console and the race show this reply as it came back, so a visitor reads what a developer
// would get from the SDK.

const refused = (blockedBy?: "hold" | "booking") =>
  refusal(
    Object.assign(new Error("taken"), {
      code: "40001",
      detail: JSON.stringify({
        deltat: 1,
        requested: { start: 0, end: 1 },
        alternatives: [],
        ...(blockedBy ? { blocked_by: blockedBy } : {}),
      }),
    })
  ).reply;

describe("the refusal the live tools show", () => {
  test.each(["hold", "booking"] as const)("names a %s in the way", (blockedBy) => {
    expect(refused(blockedBy)).toMatchObject({ code: "CONFLICT", blockedBy });
  });

  test("says nothing about it when the server did not", () => {
    expect(refused()).not.toHaveProperty("blockedBy");
  });
});
