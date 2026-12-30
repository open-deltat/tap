/**
 * The number somebody typed, with a decimal point or a decimal comma, or NaN. "1.000" is a thousand to
 * some and one to others, so it is no number here: a wrong guess would be saved without a word.
 */
export function typedNumber(text: string): number {
  const [whole = "", decimals = "", ...more] = text.trim().replaceAll(",", ".").split(".");
  const isAmbiguous = decimals.length === 3 && Number(whole) !== 0;
  if (more.length > 0 || isAmbiguous || (whole === "" && decimals === "")) return NaN;
  return Number(`${whole}.${decimals}`);
}
