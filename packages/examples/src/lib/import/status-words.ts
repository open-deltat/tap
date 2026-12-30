// What a status in a table says about the time of its booking. The lists hold only words that leave no
// doubt. Any other ("Verschoben", "Warteliste") is asked about once, because either answer is wrong
// half the time: a moved booking frees its time, and one that was moved here takes it.

export type State = "taken" | "gone" | "unconfirmed" | "free";

/** Whatever comes after one of these: "Cancelled by member", "Storniert (kurzfristig)". */
const GONE = ["cancelled", "canceled", "storniert", "abgesagt", "annulé", "annulée", "annule", "annulliert", "annullato", "annullata", "cancelado", "cancelada", "geannuleerd", "declined", "abgelehnt", "deleted", "gelöscht", "rejected", "void", "voided"];
const TAKEN = [
  "-", "ok", "active", "accepted", "approved", "arrived", "attended", "booked", "busy", "checked in", "checked out", "checked-in", "complete", "completed", "confirmed", "done", "in progress", "new", "no show", "no-show", "out of office", "paid", "partially paid", "present", "reserved", "scheduled", "unpaid", "upcoming", "working elsewhere",
  "abgeschlossen", "abwesend", "aktiv", "angenommen", "anwesend", "belegt", "beschäftigt", "bestätigt", "bezahlt", "erledigt", "erschienen", "fest", "gebucht", "geplant", "neu", "nicht bezahlt", "nicht erschienen", "reserviert", "unbezahlt",
  "confirmé", "confirmée", "payé", "payée", "réservé", "réservée", "confirmada", "confirmado", "pagada", "pagado", "reservada", "reservado", "confermata", "confermato", "pagata", "pagato", "prenotata", "prenotato", "bevestigd", "betaald", "geboekt", "gereserveerd",
];
const UNCONFIRMED = ["tentative", "provisional", "unconfirmed", "not confirmed", "vorläufig", "vorgemerkt", "unbestätigt", "nicht bestätigt", "mit vorbehalt", "unter vorbehalt", "provisoire", "provisional", "provvisorio", "voorlopig"];
const FREE = ["free", "frei", "libre", "available", "verfügbar", "libero", "vrij"];
/** With one of these in it, a word is about a booking that may be off. */
const MAYBE_GONE = ["cancel", "stornier", "abgesagt", "annul", "declin", "abgelehnt", "delet", "gelöscht", "reject", "void", "verschoben", "postponed", "rescheduled", "warteliste", "waitlist", "waiting list"];

export const YES = ["true", "yes", "y", "1", "x", "ja", "wahr", "oui", "si", "sí", "on"];
export const NO = ["", "false", "no", "n", "0", "nein", "falsch", "non", "off", "-"];

/** Null for a word only the owner knows. */
export function stateOf(status: string): State | null {
  const said = status.toLowerCase();
  if (said === "" || TAKEN.includes(said)) return "taken";
  if (UNCONFIRMED.includes(said)) return "unconfirmed";
  if (GONE.includes(said.split(" ")[0] ?? "")) return "gone";
  return null;
}
/** Outlook writes a number. Which one is free differs from version to version, so only these two are read. */
const SHOWN_AS: Readonly<Record<string, State>> = { "1": "unconfirmed", "2": "taken" };
export const stateShown = (showAs: string): State | null => (FREE.includes(showAs.toLowerCase()) ? "free" : (SHOWN_AS[showAs] ?? stateOf(showAs)));
/** At the start of a word: "avoid" has nothing to do with "void". */
export const mayBeGone = (text: string): boolean => {
  const small = [...text.toLowerCase()].map((c) => (c.toUpperCase() === c && (c < "0" || c > "9") ? " " : c)).join("");
  return MAYBE_GONE.some((word) => ` ${small}`.includes(` ${word}`));
};
export const isStatus = (text: string): boolean => stateOf(text) !== null || mayBeGone(text);
