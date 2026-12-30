import type { Metadata } from "next";
import { MIN_PASSWORD, REFUSED } from "@open-deltat/examples/lib/accounts";
import { openWelcome } from "@open-deltat/examples/lib/accounts-live";
import { refusalText } from "@open-deltat/examples/lib/own-sign-in";
import { ownSite, signsInByItself } from "@open-deltat/examples/lib/own-site";
import { Button } from "@open-deltat/examples/components/ui/button";
import { notFound } from "next/navigation";
import { AccountCard, Field, FORM } from "@/components/own-site/account-form";

export const metadata: Metadata = { title: "Set your password", robots: { index: false, follow: false }, referrer: "no-referrer" };

export default async function WelcomePage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ error?: string }> }) {
  if (!signsInByItself()) notFound();
  const link = openWelcome((await params).token);
  const { error } = await searchParams;
  if (!link) {
    return (
      <AccountCard title="This link does not work any more" error={null}>
        <p className="text-dt-ink-2">{REFUSED.link}</p>
      </AccountCard>
    );
  }
  return (
    <AccountCard title={`Set your password for ${ownSite()?.name ?? "this site"}`} error={refusalText(error)}>
      <form method="post" action="?" className={FORM}>
        <p className="text-[15px] text-dt-ink-2 [overflow-wrap:anywhere]">
          You sign in as <strong className="font-medium text-dt-ink">{link.email}</strong>
        </p>
        <Field kind="name" />
        <Field kind="new-password" minLength={MIN_PASSWORD} />
        <Button type="submit" className="h-11">
          Save and sign in
        </Button>
      </form>
    </AccountCard>
  );
}
