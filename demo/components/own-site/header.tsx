import Link from "next/link";
import type { DisplayProfile } from "@open-deltat/examples/lib/auth-session";
import { ProfileAvatar } from "@/components/profile-avatar";

// The bar of a site somebody runs themselves: their name, search, and who is signed in. Nothing of ours.

const LINK = "inline-flex h-11 items-center px-3 text-[15px] font-medium text-dt-ink-2 transition-colors hover:text-dt-ink sm:h-9 sm:text-sm";

export function OwnHeader({ name, signIn, profile }: { name: string; signIn: boolean; profile: DisplayProfile | null }) {
  return (
    <header className="relative z-40 shrink-0 border-b border-dt-line bg-dt-canvas/80 backdrop-blur-xl backdrop-saturate-150">
      <div className="mx-auto flex h-14 max-w-3xl items-center gap-1 px-4 sm:px-6">
        <Link href="/" className="mr-auto flex h-11 min-w-0 items-center text-[15px] font-semibold tracking-[-0.01em] text-dt-ink">
          <span className="truncate">{name}</span>
        </Link>
        <Link href="/search" className={LINK}>
          Search
        </Link>
        {profile ? <ProfileAvatar profile={profile} /> : null}
        {signIn && !profile ? (
          // Not a Link: sign-in leaves the app's pages, and a prefetch would start one for nobody.
          <a href="/auth/login?returnTo=/dashboard" className={LINK}>
            Sign in
          </a>
        ) : null}
      </div>
    </header>
  );
}
