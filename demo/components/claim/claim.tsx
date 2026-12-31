"use client";

import { useEffect, useEffectEvent, useRef, useState, useTransition, type ReactNode } from "react";
import { carryClaim, lookAtClaim, refuseClaim, takeOver, type ClaimView } from "@open-deltat/examples/actions/handover";
import { CLAIM_PAGE } from "@open-deltat/examples/lib/claim-link";
import { SignOutButton } from "@/components/dashboard/sign-out-button";
import { MainButton, QuietButton, Refusal } from "@/components/import/controls";
import { useLocale } from "@/lib/use-locale";
import { PagePreview } from "./page-preview";

type Shown =
  | ClaimView
  | { readonly kind: "opening" | "finishing" | "refused" | "too late" }
  /** The page itself could not be read. */
  | { readonly kind: "no answer" };

const NO_ANSWER = "We could not reach the server, so it may not have worked. Press again: pressing twice does no harm.";
const SIGN_IN = `/auth/login?returnTo=${CLAIM_PAGE}`;
const DASHBOARD = (calendarId: string) => `/dashboard/c/${calendarId}`;

/** The code stands behind the #. Null is the one that waits in a cookie while its holder signs in. */
const codeHere = (): string | null => window.location.hash.slice(1) || null;

export function Claim() {
  const [shown, setShown] = useState<Shown>({ kind: "opening" });
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useTransition();
  /** The next page is loading, so the button stays as it is. */
  const [leaving, setLeaving] = useState(false);
  /** They are asked whether the page is to go. */
  const [isRemoving, setRemoving] = useState(false);
  const locale = useLocale();
  const hasStarted = useRef(false);

  /** Keep the code where no address shows it, and go to sign in. */
  const signIn = async () => {
    const code = codeHere();
    if (code !== null) await carryClaim(code);
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- not a page: it sends the browser on to the sign-in's own address
    window.location.assign(SIGN_IN);
  };

  /** True when the browser is on its way to another page. */
  const take = async (): Promise<boolean> => {
    setError(null);
    const taken = await takeOver(codeHere()).catch(() => ({ ok: false, error: NO_ANSWER }) as const);
    if (taken.ok) {
      // Not a push: going back must not lead to a link that is used up.
      window.location.replace(DASHBOARD(taken.value.calendarId));
      return true;
    }
    if (taken.error === "SIGN_IN") {
      await signIn();
      return true;
    }
    if (taken.error === "GONE") setShown({ kind: "too late" });
    else setError(taken.error);
    return false;
  };

  const remove = async () => {
    setError(null);
    const removed = await refuseClaim(codeHere()).catch(() => ({ ok: false, error: NO_ANSWER }) as const);
    if (removed.ok) setShown({ kind: "refused" });
    else if (removed.error === "GONE") setShown({ kind: "gone" });
    else setError(removed.error);
  };

  const open = useEffectEvent(async () => {
    const view = await lookAtClaim(codeHere()).catch(() => ({ kind: "no answer" }) as const);
    if (view.kind === "taken") return window.location.replace(DASHBOARD(view.calendarId));
    // They pressed before they signed in, so they are not asked a second time.
    if (view.kind === "offered" && view.carried && view.signedInAs !== null) {
      setShown({ kind: "finishing" });
      const isLeaving = await take();
      // When it could not be done yet, the page stands there with the reason.
      return isLeaving ? undefined : setShown((now) => (now.kind === "finishing" ? view : now));
    }
    setShown(view);
  });
  useEffect(() => {
    if (hasStarted.current) return;
    hasStarted.current = true;
    void open();
  }, []);
  useEffect(() => {
    // Another link opened in the same tab changes only what is behind the #, which loads nothing.
    const reload = () => window.location.reload();
    // Back from the sign-in, the browser may show the page as it was left, with its button still busy.
    const restored = (e: PageTransitionEvent) => e.persisted && reload();
    window.addEventListener("hashchange", reload);
    window.addEventListener("pageshow", restored);
    return () => {
      window.removeEventListener("hashchange", reload);
      window.removeEventListener("pageshow", restored);
    };
  }, []);

  switch (shown.kind) {
    case "opening":
      return <Note title="Opening the link" quiet />;
    case "finishing":
      return <Note title="Making it yours" quiet />;
    case "taken":
      return null;
    case "gone":
      return (
        <Note title="This link does not work">
          It may have been used or withdrawn, it may have run out, or a part of it got lost on the way. Ask whoever sent it to you for a new one.
        </Note>
      );
    case "too late":
      return (
        <Note title="This link has just stopped working">
          Somebody else took the page over a moment before you, or it was withdrawn or removed. If it should be yours, ask whoever sent you the link.
        </Note>
      );
    case "slow down":
      return <Note title="One moment">{shown.error}</Note>;
    case "no answer":
      return (
        <Note title="We could not reach the server" action={<MainButton onClick={() => window.location.reload()}>Open the link again</MainButton>}>
          Nothing has changed.
        </Note>
      );
    case "refused":
      return (
        <Note title="The page is off the site">
          Thank you for saying so. Nobody can open it or book on it, and your link no longer works. Whoever made it sees that you asked for this. If you pressed by mistake, ask whoever sent you the link for a new one.
        </Note>
      );
    case "own":
      return (
        <Note title="This is your own link" action={<MainButton onClick={() => window.location.assign(DASHBOARD(shown.calendarId))}>Go to your calendar</MainButton>}>
          The booking page is yours already, so nothing has changed. Whoever you send the link to sees a preview of it here, and a button to take it over.
        </Note>
      );
    case "offered": {
      const { calendar, turnoverMinutes, opening, until, isLive, signedInAs } = shown;
      const lastDay = new Intl.DateTimeFormat(locale, { day: "numeric", month: "long" }).format(until);
      return (
        <main className="mx-auto grid w-full max-w-6xl gap-10 px-6 py-10 sm:py-16 lg:grid-cols-[1fr_1.3fr] lg:items-start lg:gap-14">
          <div className="flex min-w-0 flex-col gap-6">
            <h1 className="text-3xl font-semibold tracking-tight text-balance text-dt-ink [overflow-wrap:anywhere] sm:text-4xl">Is “{calendar.name}” yours?</h1>
            {isRemoving ? null : (
              <div className="flex max-w-prose flex-col gap-3 text-[16px] leading-relaxed text-dt-ink-2">
                {isLive ? (
                  <p>Somebody wants to hand this booking page on {window.location.host} to you. Guests have booked on it already. Take it over, and their bookings come with it.</p>
                ) : (
                  <>
                    <p>
                      {window.location.host} is a site where guests book with businesses online. Somebody prepared this page there for you. Your business did not publish it, and it isn’t live: nobody can find it or book on it.
                    </p>
                    <p>Take it over and it is yours. You check the opening hours, then you open it for bookings.</p>
                  </>
                )}
              </div>
            )}
            {isRemoving ? (
              <div className="flex flex-col gap-4">
                <h2 className="text-lg font-semibold tracking-tight text-dt-ink">Remove this page?</h2>
                <p className="max-w-prose text-[16px] leading-relaxed text-dt-ink-2">
                  Nobody will be able to open it any more, and your link stops working. Whoever made it sees that you asked for this.{isLive ? " What guests have booked stays booked." : ""}
                </p>
                <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
                  <MainButton busy={busy} onClick={() => start(remove)}>
                    Yes, remove it
                  </MainButton>
                  {/* Focus lands on the harmless answer, so a second Enter changes nothing. */}
                  <QuietButton autoFocus disabled={busy} onClick={() => setRemoving(false)}>
                    No, go back
                  </QuietButton>
                </div>
                {error ? <Refusal>{error}</Refusal> : null}
              </div>
            ) : (
              <>
                <div className="flex flex-col gap-3">
                  <MainButton
                    busy={busy || leaving}
                    className="w-full sm:w-auto sm:self-start"
                    onClick={() =>
                      start(async () => {
                        const isLeaving = await (signedInAs === null ? signIn().then(() => true) : take()).catch(() => {
                          setError(NO_ANSWER);
                          return false;
                        });
                        setLeaving(isLeaving);
                      })
                    }
                  >
                    {signedInAs ? "Yes, take it over" : "Yes, sign in and take it over"}
                  </MainButton>
                  {error ? <Refusal>{error}</Refusal> : null}
                  {signedInAs ? (
                    <div className="text-sm text-dt-ink-2 [overflow-wrap:anywhere]">
                      The page goes to {signedInAs.email ? <strong className="font-medium text-dt-ink">{signedInAs.email}</strong> : "the account you are signed in with"}. If that is the wrong account, sign out and open the link again.{" "}
                      <SignOutButton className="inline-flex min-h-11 items-center font-medium text-dt-ink underline underline-offset-4 sm:min-h-6" />
                    </div>
                  ) : null}
                  <p className="text-sm text-dt-ink-3">The link works once, until {lastDay}.</p>
                </div>
                <div className="border-t border-dt-line pt-3">
                  <QuietButton className="px-0 underline" onClick={() => setRemoving(true)}>
                    This isn’t mine, please remove it
                  </QuietButton>
                </div>
              </>
            )}
          </div>
          <PagePreview calendar={calendar} turnoverMinutes={turnoverMinutes} opening={opening} label={isLive ? "What guests see" : "Preview. Not live, nobody can book here."} />
        </main>
      );
    }
  }
}

function Note({ title, children, action, quiet = false }: { title: string; children?: ReactNode; action?: ReactNode; /** Shown only when it takes long enough to wonder. */ quiet?: boolean }) {
  return (
    <main
      aria-busy={quiet}
      className={`mx-auto flex w-full max-w-xl flex-col items-start gap-4 px-6 py-16 sm:py-24 ${quiet ? "animate-in fade-in fill-mode-backwards delay-300 motion-reduce:animate-none" : ""}`}
    >
      <h1 className="text-2xl font-semibold tracking-tight text-balance text-dt-ink sm:text-3xl">{title}</h1>
      {children ? <p className="text-[16px] leading-relaxed text-pretty text-dt-ink-2">{children}</p> : null}
      {action ? <div className="pt-2">{action}</div> : null}
    </main>
  );
}
