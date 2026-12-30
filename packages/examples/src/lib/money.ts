/** "€20.00", in the reader's own style where there is one. */
export function formatMoney(cents: number, currency: string, locale?: string): string {
  try {
    return new Intl.NumberFormat(locale, { style: "currency", currency }).format(cents / 100);
  } catch {
    // An owner can store a currency code that no browser knows.
    return `${(cents / 100).toFixed(2)} ${currency}`;
  }
}
