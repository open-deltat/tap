import { formatMoney } from "@open-deltat/examples/lib/money";

/** null, and 0, are free of charge. */
export const formatPrice = (cents: number | null, currency: string): string =>
  cents ? formatMoney(cents, currency, "en-GB") : "Free";
