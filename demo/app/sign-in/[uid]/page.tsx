import type { Metadata } from "next";
import { MIN_PASSWORD } from "@open-deltat/examples/lib/accounts";
import { refusalText } from "@open-deltat/examples/lib/own-sign-in";
import { ownSignIn } from "@open-deltat/examples/lib/own-sign-in-live";
import { ownSite } from "@open-deltat/examples/lib/own-site";
import { Button } from "@open-deltat/examples/components/ui/button";
import { AccountCard, Field, FORM } from "@/components/own-site/account-form";

export const metadata: Metadata = { title: "Sign in", robots: { index: false, follow: false }, referrer: "no-referrer" };

const QUIET = "inline-flex h-11 items-center self-start text-[15px] font-medium text-dt-ink-2 underline decoration-dt-line-strong underline-offset-4 hover:text-dt-ink";

export default async function SignInPage({ params, searchParams }: { params: Promise<{ uid: string }>; searchParams: Promise<{ new?: string; error?: string }> }) {
  const { uid } = await params;
  const { new: joining, error } = await searchParams;
  const view = (await ownSignIn()?.view(uid)) ?? null;
  const site = ownSite()?.name ?? "this site";

  if (!view) {
    return (
      <AccountCard title="This sign-in has run out" error={null}>
        <p className="text-dt-ink-2">If an assistant sent you here, ask it to connect again.</p>
        <Button asChild className="h-11 self-start">
          <a href="/auth/login?returnTo=/dashboard">Sign in to {site}</a>
        </Button>
      </AccountCard>
    );
  }
  if (view.kind === "agree") {
    return (
      <AccountCard title={`Let this assistant act for you at ${site}?`} error={null}>
        <form method="post" className={FORM}>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-[15px] [overflow-wrap:anywhere]">
            <dt className="text-dt-ink-3">Calls itself</dt>
            <dd className="text-dt-ink">{view.assistant}</dd>
            <dt className="text-dt-ink-3">Sends you to</dt>
            <dd className="font-medium text-dt-ink">{view.returnsTo}</dd>
            <dt className="text-dt-ink-3">Your account</dt>
            <dd className="text-dt-ink">{view.email}</dd>
          </dl>
          <p className="text-[15px] leading-relaxed text-dt-ink-2">
            It can see, book and cancel whatever you can. Anybody can pick a name, so agree only if you just connected an assistant yourself.
          </p>
          <div className="flex flex-wrap gap-3">
            <Button type="submit" name="act" value="agree" className="h-11">
              Let it act for me
            </Button>
            <Button type="submit" name="act" value="refuse" variant="outline" className="h-11">
              No
            </Button>
          </div>
        </form>
      </AccountCard>
    );
  }
  const goal = view.forAssistant ? ", so your assistant can connect" : "";
  if (joining) {
    return (
      <AccountCard title={`Make an account at ${site}${goal}`} error={refusalText(error)}>
        <form method="post" action={`/sign-in/${uid}`} className={FORM}>
          <Field kind="name" />
          <Field kind="email" />
          <Field kind="new-password" minLength={MIN_PASSWORD} />
          <Button type="submit" name="act" value="sign-up" className="h-11">
            Make account
          </Button>
        </form>
        <a href={`/sign-in/${uid}`} className={QUIET}>
          I have an account
        </a>
      </AccountCard>
    );
  }
  return (
    <AccountCard title={`Sign in to ${site}${goal}`} error={refusalText(error)}>
      <form method="post" action={`/sign-in/${uid}`} className={FORM}>
        <Field kind="email" />
        <Field kind="password" />
        <Button type="submit" name="act" value="sign-in" className="h-11">
          Sign in
        </Button>
        <p className="text-sm text-dt-ink-3">Forgot your password? Ask whoever runs this site for a new link.</p>
      </form>
      <a href={`/sign-in/${uid}?new=1`} className={QUIET}>
        Make an account
      </a>
    </AccountCard>
  );
}
