import { notFound, redirect } from "next/navigation";
import { callerIp } from "@open-deltat/examples/lib/caller";
import { accountNames, farBookings } from "@open-deltat/examples/lib/names-live";
import { AmbientBackground } from "@/components/ambient-background";
import { NotNow } from "@/components/names/not-now";
import { PlaceList } from "@/components/place-list";

export default async function NamePage({ params }: { params: Promise<{ name: string }> }) {
  const { name } = await params;
  const account = accountNames.accountOf(name);
  // An account's own name is known to us and shown to nobody, so the short name stands on top.
  const found = account ? ({ ok: true, value: { site: name, places: accountNames.places(account) } } as const) : await farBookings.home(name, await callerIp());
  if (!found.ok) {
    if (found.why === "unavailable") notFound();
    return <NotNow name={name} why={found.why} href={`/at/${name}`} />;
  }
  const { site, places } = found.value;
  const rows = places.map((p) => ({ ...p, href: `/at/${name}/b/${p.id}` }));
  const [only, ...more] = rows;
  if (only && more.length === 0) redirect(only.href);
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-8 px-4 pt-12 sm:px-6">
      <AmbientBackground />
      <h1 className="text-[2rem] font-semibold tracking-[-0.025em] text-balance text-dt-ink [overflow-wrap:anywhere]">{site}</h1>
      {rows.length > 0 ? (
        <PlaceList places={rows} />
      ) : (
        <p className="text-dt-ink-2">Nothing can be booked here yet. If you were sent a link to a calendar, open that link.</p>
      )}
    </main>
  );
}
