import { expect, test } from "bun:test";
import { requireDisplayText } from "../display-text";
import { normalizeBookableName } from "../public-bookables";
import { ANSWERS } from "../name-wire";

/** Each is one character that takes room, or none, and shows nothing. */
const INVISIBLE = { "Hangul filler": "\u3164", "Hangul choseong filler": "\u115f", "halfwidth filler": "\uffa0", "braille blank": "\u2800", "combining joiner": "\u034f", "variation selector": "\ufe0f", "zero width space": "\u200b", "no-break space": "\u00a0", "accent on nothing": "\u0301", "tag letter": "\u{e0041}" };

for (const [what, c] of Object.entries(INVISIBLE)) {
  test(`a calendar cannot be called ${what}, also not many or with spaces, and a server's answer with one is none`, () => {
    for (const name of [c, c.repeat(5), `${c} ${c}`]) {
      expect(() => normalizeBookableName(name)).toThrow("required");
      expect(ANSWERS.home.safeParse({ site: name, places: [] }).success).toBe(false);
    }
  });
}

test("names with letters of any script, emoji, digits or signs stay as they are typed", () => {
  for (const name of ["Court 1", "Zahnärztin", "テニス", "테니스", "मंदिर", "ملعب", "🎾", "👩‍⚕️".replaceAll("\u200d", ""), "❤️", "#1", "é", "e\u0301", "7", "A\u3164B"]) expect(requireDisplayText(name, { field: "name", maxLength: 60 })).toBe(name);
});
