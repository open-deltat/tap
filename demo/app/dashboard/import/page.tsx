import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { whoAmI } from "@open-deltat/examples/actions/my-bookables";
import { authEnabled, hasSessionCookie } from "@open-deltat/examples/lib/auth-session";
import { AmbientBackground } from "@/components/ambient-background";
import { SessionEnded } from "@/components/dashboard/session-ended";
import { ImportWizard } from "@/components/import/import-wizard";

export const metadata = { title: "Bring your calendar over" };

export default async function ImportPage() {
  if (!(await whoAmI())) {
    if (!authEnabled()) redirect("/");
    if (!(await hasSessionCookie())) redirect("/auth/login?returnTo=/dashboard/import");
    return <SessionEnded title="Bring your calendar over" returnTo="/dashboard/import" />;
  }
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-8 sm:px-6 sm:py-10">
      <AmbientBackground />
      <div>
        <Link href="/dashboard" className="flex min-h-11 w-fit items-center gap-1.5 text-[14px] text-dt-ink-2 transition-colors hover:text-dt-ink">
          <ArrowLeft className="size-4" /> Your calendars
        </Link>
        <h1 className="mt-1 text-balance text-[1.75rem] font-semibold tracking-[-0.02em] text-dt-ink">Bring your calendar over</h1>
      </div>
      <ImportWizard />
    </main>
  );
}
