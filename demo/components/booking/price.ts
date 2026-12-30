/** null, and 0, are free of charge. */
export function formatPrice(cents: number | null, currency: string): string {
  if (!cents) return "Free";
  try {
    return new Intl.NumberFormat("en-GB", { style: "currency", currency }).format(cents / 100);
  } catch {
    // An owner's currency code that Intl does not accept.
    return `${(cents / 100).toFixed(2)} ${currency}`;
  }
}
