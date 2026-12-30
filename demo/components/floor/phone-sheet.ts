// On a phone the plan fills the screen, so what belongs to the pressed table rises over it from below.

export const PHONE_SHEET =
  "border-dt-line bg-dt-surface max-lg:fixed max-lg:inset-x-0 max-lg:bottom-0 max-lg:z-40 max-lg:max-h-[85dvh] max-lg:overflow-y-auto max-lg:rounded-t-2xl max-lg:border-t max-lg:p-5 max-lg:pb-[max(1.25rem,env(safe-area-inset-bottom))] max-lg:shadow-dt-float";

/** Bring the pressed table up to where the sheet does not reach, once the sheet is there. Beside a sidebar nothing covers it. */
export function keepInView(itemName: string) {
  if (!window.matchMedia("(max-width: 63.999rem)").matches) return;
  const drawn = document.querySelector(`[data-item="${CSS.escape(itemName)}"]`);
  if (!drawn) return;
  const clear = drawn.getBoundingClientRect().bottom < window.innerHeight / 3;
  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  // To the middle of a drawing that scrolls sideways, whose edge is faded.
  drawn.scrollIntoView({ block: clear ? "nearest" : "start", inline: "center", behavior: still ? "auto" : "smooth" });
}
