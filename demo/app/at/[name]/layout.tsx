import type { Metadata } from "next";
import type { ReactNode } from "react";
import Link from "next/link";
import { authEnabled, getSessionPrincipal } from "@open-deltat/examples/lib/auth-session";
import { nameAddress } from "@open-deltat/examples/lib/name-address";
import { nameProblem } from "@open-deltat/examples/lib/name-rules";
import { nameHub } from "@open-deltat/examples/lib/names-live";
import { reportMailto } from "@/lib/contact";
import { SITE } from "@/lib/seo";

// Every page of a name (https://delt.at/at/club, or https://club.delt.at). The calendars on it are
// somebody else's, on their own server or in their account here, and their words are shown as text and
// nothing else: the title, the icon, the links and the pictures are all ours.

type Params = { params: Promise<{ name: string }> };
const OURS = new URL(SITE.url).host;
const addressOf = (name: string) => (nameProblem(name) === null ? nameAddress(name).split("://").at(-1) ?? OURS : OURS);

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const title = addressOf((await params).name);
  const about = { title, description: "Pick a time and book it.", images: [] };
  return { title: { absolute: title }, description: about.description, robots: { index: false, follow: false }, openGraph: about, twitter: about };
}

const LINK = "inline-flex h-11 items-center text-[15px] font-medium text-dt-ink-2 transition-colors hover:text-dt-ink sm:h-9 sm:text-sm";
const FOOT = "inline-flex h-11 items-center hover:text-dt-ink sm:h-auto";

export default async function NameLayout({ children, params }: Params & { children: ReactNode }) {
  const { name } = await params;
  const [address, home] = [addressOf(name), `/at/${encodeURIComponent(name)}`];
  const signedIn = (await getSessionPrincipal()) !== null;
  /** Whether the calendars are on somebody's own server or in an account here. Undefined when nobody has the name, or it is offline. */
  const kind = nameHub()?.names.holderOf(name)?.kind;
  return (
    <div className="flex min-h-full flex-col">
      <header className="relative z-40 shrink-0 border-b border-dt-line bg-dt-canvas/80 backdrop-blur-xl backdrop-saturate-150">
        <div className="mx-auto flex h-14 max-w-6xl items-center gap-4 px-4 sm:px-6">
          <Link href={home} className="mr-auto flex h-11 min-w-0 items-center text-[15px] font-semibold tracking-[-0.01em] text-dt-ink">
            <span className="truncate">{address}</span>
          </Link>
          {signedIn && kind !== "server" ? (
            // Not a Link: that page has the site's own bar, which only a new page brings.
            <a href="/dashboard/bookings" className={LINK}>
              Your bookings
            </a>
          ) : signedIn ? (
            <Link href={`${home}/bookings`} className={LINK}>
              Your bookings
            </Link>
          ) : authEnabled() ? (
            // Not a Link: sign-in leaves the app's pages, and a prefetch would start one for nobody.
            <a href={`/auth/login?returnTo=${encodeURIComponent(home)}`} className={LINK}>
              Sign in
            </a>
          ) : null}
        </div>
      </header>
      <div className="flex-1">{children}</div>
      <footer className="mx-auto mt-10 flex w-full max-w-6xl flex-col gap-1 px-4 pb-6 text-[13px] text-dt-ink-3 sm:px-6">
        {kind ? (
          <p className="border-t border-dt-line pt-5 text-pretty">
            What you book here is between you and whoever runs this page.{" "}
            {kind === "account"
              ? `They chose the address and the words. ${OURS} keeps the calendar and the bookings for them.`
              : `They chose the address, and their own server keeps the bookings. ${OURS} only shows it.`}
          </p>
        ) : null}
        <div className={`flex flex-wrap items-center gap-x-6 ${kind ? "" : "border-t border-dt-line pt-3"}`}>
          <a href={reportMailto(address)} className={FOOT}>
            Report this page
          </a>
          <a href={`${SITE.url}/impressum`} className={FOOT}>
            Legal notice of {OURS}
          </a>
        </div>
      </footer>
    </div>
  );
}
