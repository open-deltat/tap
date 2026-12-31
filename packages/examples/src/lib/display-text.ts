// One sanitizer for every piece of free text a stranger can put on a public page. Both the name of
// a bookable and the name a person books under land in a rendered page, in server logs, and (once
// the agent catalogue exists) in model context, so they get identical treatment. Two call sites
// with one rule beats two call sites that drift.

/**
 * Control and format characters become a space rather than being deleted.
 *
 * A raw newline, an ANSI escape, or a right-to-left override lets one field impersonate the output
 * around it. Deleting them would weld neighbouring words together and hide that anything was
 * removed; a space keeps the text readable and the tampering visible.
 *
 * Some letters and symbols show nothing either: Hangul fillers, variation selectors, a braille cell
 * without dots. Inside a text they belong to it (a red heart is a black one with a selector). A text
 * made of nothing else is empty.
 */
export function collapseDisplayText(raw: string): string {
  const text = raw
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return /^[\p{Default_Ignorable_Code_Point}\u2800\s]*$/u.test(text) ? "" : text;
}

/**
 * Whether there is anything to see in it. Some letters are drawn as nothing (Unicode calls them
 * ignorable, the Hangul fillers among them), and so is the empty braille pattern. A link with only
 * those has no text to click on.
 */
export const canBeSeen = (text: string): boolean => /[\p{L}\p{N}\p{P}\p{S}]/u.test(text.replace(/[\p{Default_Ignorable_Code_Point}\u2800]/gu, ""));

/** Collapse, then insist the result is a usable one-line label. Throws with a message meant for the person typing. */
export function requireDisplayText(raw: string, opts: { field: string; maxLength: number }): string {
  const text = collapseDisplayText(raw);
  if (!canBeSeen(text)) {
    throw new Error(`A ${opts.field} is required.`);
  }
  if (text.length > opts.maxLength) {
    throw new Error(`A ${opts.field} can be at most ${opts.maxLength} characters.`);
  }
  return text;
}
