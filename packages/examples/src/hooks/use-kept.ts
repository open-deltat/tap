import { useState } from "react";

/**
 * A suggestion that stays while the visitor looks at the same thing. Without this it would jump to a
 * better one each time somebody else books or cancels, just as the visitor presses the button.
 */
export function useKept<T>(about: string, suggestion: T, isStillGood: (kept: T) => boolean): T {
  const [kept, setKept] = useState({ about, value: suggestion });
  if (kept.about === about && (kept.value === suggestion || isStillGood(kept.value))) return kept.value;
  setKept({ about, value: suggestion });
  return suggestion;
}
