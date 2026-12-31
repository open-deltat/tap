const isDigit = (c: string) => c >= "0" && c <= "9";
const digitsOf = (text: string) => [...text].filter(isDigit).join("");

/**
 * Which entry of a list somebody means who types: "nu" is Number, and 9, 930 and 9:30 are times.
 * -1 for none.
 */
export function findTyped(labels: readonly string[], typed: string): number {
  const text = typed.trim().toLowerCase();
  if (text === "") return -1;
  const begins = labels.findIndex((label) => label.toLowerCase().startsWith(text));
  const digits = digitsOf(text);
  if (digits === "" || ![...text].every((c) => isDigit(c) || c === ":" || c === ".")) return begins;
  // Nobody types the 0 of 09:00, so a first 9 or 1 is that hour, and only 17 is not 01:7.
  const early = labels.findIndex((label) => label.startsWith("0") && digitsOf(label).slice(1).startsWith(digits));
  if (digits.length === 1 && digits !== "0" && early >= 0) return early;
  if (begins >= 0) return begins;
  const plain = labels.findIndex((label) => digitsOf(label).startsWith(digits));
  return plain >= 0 ? plain : early;
}
