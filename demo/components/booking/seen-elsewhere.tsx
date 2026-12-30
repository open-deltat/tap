import { formatPrice } from "@/components/booking/price";

/** `seen` in the address: the price another site's search showed, for example "2400EUR" (bookingLinkOf). */
export function readSeen(seen: string | undefined): { cents: number; currency: string } | null {
  if (!seen) return null;
  const [cents, currency] = [Number(seen.slice(0, -3)), seen.slice(-3)];
  const letters = [...currency].every((c) => c >= "A" && c <= "Z");
  return letters && currency.length === 3 && Number.isSafeInteger(cents) && cents >= 0 ? { cents, currency } : null;
}

/** A search's copy can be out of date, or made up. This server's price is the one that counts. */
export function SeenElsewhere({ seen, priceCents, currency }: { seen: string | undefined; priceCents: number | null; currency: string }) {
  const before = readSeen(seen);
  if (!before || (before.cents === (priceCents ?? 0) && (before.currency === currency || before.cents === 0))) return null;
  return (
    <p role="status" className="mx-auto mt-6 w-[calc(100%-2rem)] max-w-2xl rounded-xl bg-dt-held-soft px-3.5 py-2.5 text-[15px] text-dt-held-ink">
      {priceCents ? `This costs ${formatPrice(priceCents, currency)}` : "This is free of charge"} here. The search you came from
      {before.cents ? ` showed ${formatPrice(before.cents, before.currency)}.` : " showed it as free."}
    </p>
  );
}
