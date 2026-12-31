import { formatMoney } from "@open-deltat/examples/lib/money";

/** null, and 0, are free of charge. */
export const formatPrice = (cents: number | null, currency: string): string =>
  cents ? formatMoney(cents, currency, "en-GB") : "Free";

/** Several prices, from the cheapest to the dearest. Null where nothing costs anything. */
export function formatPrices(cents: readonly number[], currency: string): string | null {
  const [cheapest, dearest] = [Math.min(...cents), Math.max(...cents)];
  if (cents.length === 0 || dearest === 0) return null;
  if (cheapest === dearest) return formatPrice(dearest, currency);
  return cheapest === 0 ? `up to ${formatPrice(dearest, currency)}` : `${formatPrice(cheapest, currency)} to ${formatPrice(dearest, currency)}`;
}
