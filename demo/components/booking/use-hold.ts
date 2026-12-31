"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import type { Price } from "@open-deltat/examples/lib/agreed-price";
import type { Asked, CancelRule, Refusal } from "@open-deltat/examples/lib/booking-rules";
import type { MailReach } from "@open-deltat/examples/lib/guest-mail";
import { commitPublicHold, holdPublicSlot, releasePublicHold } from "@open-deltat/examples/actions/public-booking";
import { startPayment } from "@open-deltat/examples/actions/payments";
import { readFarId } from "@open-deltat/examples/lib/far-id";
import { beaconReleaseHold, forgetHold, rememberHold, takeAbandonedHold } from "@open-deltat/examples/lib/hold-release";
import type { Slot } from "./slots";
import type { Confirmed } from "./booked-next";
import { useGuestForm } from "./guest-form";
import type { Prefill } from "./prefill";
import { refusalOf, SIGN_IN_TO_BOOK } from "./booker-refusal";

// One visitor's hold, from picking a time to booked, paid or given back. Shared by the pages that
// book a calendar, a table or seat on a plan, and somebody on a list.

export interface Wanted extends Slot {
  /** What is asked for: the calendar, the tables or seats picked on its plan, or somebody on its list. */
  readonly ids: Ids;
  /** What the page says these cost together. */
  readonly priceOf: (ids: Ids) => Price;
}
type Ids = readonly [string, ...string[]];
export interface Held extends Slot {
  /** What is held. Whoever was free, where the calendar was asked for and has a list of people or rooms. */
  readonly ids: Ids;
  /** What the page says all of it costs together. */
  readonly price: Price;
  readonly holdId: string;
  readonly expiresAt: number;
  /** Until when they will be able to cancel it by themselves. */
  readonly cancel: CancelRule;
  /** Who a confirmation can go to. */
  readonly mail: MailReach;
  /** The price this visitor saw first, when the owner has raised it since. */
  readonly before: Price | null;
}

export type Hold = ReturnType<typeof useHold>;

const secondsUntil = (at: number): number => Math.max(0, Math.ceil((at - Date.now()) / 1000));

export function useHold({
  pageId,
  asked,
  prefill,
  reload,
  onBooked,
}: {
  /** The calendar the page shows. A hold is noted under it, and giving one back works with any of the page's ids. */
  pageId: string;
  /** What the calendar asks of whoever books. */
  asked: Asked;
  prefill: Prefill;
  /** Read what is free again. */
  reload: () => Promise<void>;
  onBooked: (confirmed: Confirmed) => void;
}) {
  const router = useRouter();
  const [held, setHeld] = useState<Held | null>(null);
  /** What a signed-out visitor picked on a calendar that books only for signed-in people. */
  const [signInFor, setSignInFor] = useState<Wanted | null>(null);
  /** They booked, and nobody can say yet whether it worked. Until that is known the page claims neither. */
  const [unclear, setUnclear] = useState(false);
  /** Seconds left on the current hold, so the visitor can see their time running out. Only of use while there is one. */
  const [secondsLeft, setSecondsLeft] = useState(0);
  /**
   * Who books and what they answer. Kept app-side for the owner (booking-details), never in deltat, never
   * shown publicly. It stays when a hold ends or another time is picked, and starts over once it is booked.
   */
  const form = useGuestForm(asked, prefill);
  const [pending, start] = useTransition();

  // The hold that still owes a release, in a ref rather than state so the teardown listener and the
  // unmount cleanup read the current value instead of the one captured when they were registered.
  const outstanding = useRef<string | null>(null);
  /** The held time now belongs to a payment, and this page is on its way to Stripe. */
  const paying = useRef(false);

  const refresh = useCallback(async () => {
    // The address already is the payment's page, and an action sent from there finds no booker.
    if (!paying.current) await reload();
  }, [reload]);
  /** For after a wait: by then the visitor may be looking at another day. */
  const refreshNow = useRef(refresh);
  useEffect(() => {
    refreshNow.current = refresh;
  }, [refresh]);

  /** Stop tracking a hold without touching it. For an id that is already spent or already gone. */
  const dropHold = useCallback(() => {
    outstanding.current = null;
    forgetHold(pageId);
  }, [pageId]);

  /** Hand the slot back now rather than at the TTL. Safe to call with nothing outstanding. */
  const releaseOutstanding = useCallback(async () => {
    const holdId = outstanding.current;
    dropHold();
    if (holdId) await releasePublicHold(pageId, holdId);
    return holdId !== null;
  }, [dropHold, pageId]);
  /** The same, and show it as free again. */
  const giveBack = useCallback(async () => {
    if (await releaseOutstanding()) await refreshNow.current();
  }, [releaseOutstanding]);

  // The in-app path: React really does unmount on a client-side navigation, so the action has a live
  // document to run in and the slot comes back in milliseconds.
  useEffect(
    () => () => {
      void releaseOutstanding();
    },
    [releaseOutstanding]
  );

  // Tick the hold down. Without this the visitor types their name against a silent deadline and
  // discovers it passed only when confirming fails. On expiry the server has already dropped the
  // hold, so this only catches the UI up: forget the id (releasing it would be a wasted call) and
  // reload so the slot reappears for whoever wants it next.
  useEffect(() => {
    if (!held || unclear) return;
    const tick = () => {
      const remaining = secondsUntil(held.expiresAt);
      setSecondsLeft(remaining);
      if (remaining === 0) {
        dropHold();
        setHeld(null);
        toast.info("That hold expired. Pick a time again.");
        void refresh();
      }
    };
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [held, unclear, dropHold, refresh]);

  // A hold this tab placed before a reload or a crash. The teardown beacon below usually got there
  // first and release is idempotent, so this costs a round trip in the common case and is the only
  // thing that works at all when the tab was killed without running any handler. Releasing then
  // reloading, so the visitor sees the slot they just gave back rather than their own ghost.
  //
  // Guarded to one sweep per page: `refresh` is in the deps so the reload is never stale, but that
  // makes the effect re-run whenever it changes, and a sweep at that point could take the note for a
  // hold placed seconds ago rather than one left by a dead document.
  const swept = useRef<string | null>(null);
  useEffect(() => {
    if (swept.current === pageId) return;
    swept.current = pageId;
    const abandoned = takeAbandonedHold(pageId);
    if (!abandoned) return;
    void releasePublicHold(pageId, abandoned).then(refresh);
  }, [pageId, refresh]);

  useEffect(() => {
    // `pagehide` is the last event a document gets before a reload, a close, or a navigation away.
    // `visibilitychange` would also fire on a plain tab switch, which must NOT release: a hold is
    // sized to survive someone leaving to check with a colleague.
    const onPageHide = () => {
      const holdId = outstanding.current;
      // The note in sessionStorage deliberately stays put. sendBeacon reports that the browser
      // accepted the beacon, never that it arrived, so the next mount's sweep is still the backstop.
      if (holdId) beaconReleaseHold(pageId, holdId);
    };
    // Coming back through bfcache restores the live page with its hold state intact, but the hold
    // itself went out with the beacon. Drop it so the UI stops claiming a slot we no longer have.
    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      // Back from Stripe. The address is the payment's page by now, which knows how it stands.
      if (paying.current) {
        window.location.reload();
        return;
      }
      dropHold();
      setHeld(null);
      void refresh();
    };
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [pageId, dropHold, refresh]);

  /** Hold this. Whatever the visitor held before is given back once the new hold stands. */
  const pick = (wanted: Wanted) => {
    start(async () => {
      const result = await holdPublicSlot(wanted.ids, wanted.start, wanted.end);
      if (!result.ok) {
        const refused = refusalOf(result.error);
        // Signing in is a way forward, so it is shown in place of the form, not flashed as a toast.
        if (refused.kind === "sign-in") {
          setSignInFor(wanted);
          return;
        }
        toast.error(refused.text);
        void refresh();
        return;
      }
      const { holdId, expiresAt, cancel, mail } = result.value;
      const [first, ...more] = result.value.ids;
      const ids: Ids = first ? [first, ...more] : wanted.ids;
      void giveBack();
      // Recorded before the render, so a teardown one tick later already finds it.
      outstanding.current = holdId;
      rememberHold(pageId, { holdId, expiresAt });
      setSignInFor(null);
      setSecondsLeft(secondsUntil(expiresAt));
      setHeld({ ids, price: wanted.priceOf(ids), start: wanted.start, end: wanted.end, holdId, expiresAt, cancel, mail, before: null });
    });
  };

  /** Until what was let go has been read as free again, the page would show it as taken by somebody. */
  const [lettingGo, setLettingGo] = useState(false);
  /** Give back what is held and start over. */
  const letGo = () => {
    if (outstanding.current) {
      setLettingGo(true);
      void giveBack().finally(() => setLettingGo(false));
    }
    setHeld(null);
    setUnclear(false);
    setSignInFor(null);
  };

  /** Not booked, and the hold stands. That ends not knowing, so it is given back again when they leave. */
  const keepHolding = ({ holdId, expiresAt }: Held) => {
    outstanding.current = holdId;
    rememberHold(pageId, { holdId, expiresAt });
    setUnclear(false);
  };

  /** At the fields when it is about them, else as a message. What they typed stays, also for another time. */
  const showRefusal = (refusal: Refusal) => {
    form.refused(refusal);
    if (refusal.fields) return;
    const refused = refusalOf(refusal.error);
    toast.error(refused.kind === "message" ? refused.text : SIGN_IN_TO_BOOK);
    if (!refusal.isLost) return;
    letGo();
    // The owner may have changed how this calendar books, and picking again would meet the same refusal.
    router.refresh();
  };

  const confirm = () => {
    const filled = held && form.check();
    if (!filled) return;
    start(async () => {
      const committed = commitPublicHold(held.ids[0], held.holdId, filled, held.price);
      // On somebody's own server the same hold can be asked about again, and answers for the first time.
      const far = readFarId(held.ids[0]) !== null;
      const result = await (far ? committed.catch(() => ({ ok: true, value: { kind: "unclear" } }) as const) : committed);
      if (!result.ok) {
        if (unclear) {
          if (result.isLost) void refresh();
          else keepHolding(held);
        }
        showRefusal(result);
        return;
      }
      const { value } = result;
      switch (value.kind) {
        case "costs_more":
          // The form asks again with the new price, and the rest of the page learns it too.
          keepHolding(held);
          setHeld({ ...held, price: value.price, before: held.before ?? held.price });
          router.refresh();
          return;
        case "unclear":
          // It may be booked, so nothing here may give it back or let it run out.
          dropHold();
          setUnclear(true);
          return;
        case "not_asked":
          // Still held, or still unclear, as before.
          toast.error(value.why);
          return;
        case "booked":
          // Drop, never release: committing spends the hold id, so anything that swept it later would
          // be a round trip that can only fail.
          dropHold();
          setUnclear(false);
          setHeld(null);
          form.reset();
          onBooked({ ...held, ...value, email: filled.email ?? "" });
          void refresh();
      }
    });
  };

  /** Pay for the held time: with the saved card, at the price shown here, or on Stripe's page, which shows its own. */
  const pay = (withSavedCard: boolean) => {
    const filled = held && form.check();
    if (!filled) return;
    start(async () => {
      const result = await startPayment(held.ids[0], held.holdId, filled, withSavedCard ? held.price : null).catch(
        () => ({ ok: false, error: "No answer, so we can't tell if it went through. Press again: you never pay twice for this time." }) as const
      );
      if (!result.ok) {
        showRefusal(result);
        return;
      }
      // Leaving this page gives a held time back, and this one has to outlive it.
      dropHold();
      paying.current = true;
      // So that Back from Stripe lands on the payment, not on a calendar where the time looks taken.
      window.history.replaceState(null, "", `/b/${held.ids[0]}/payment/${held.holdId}`);
      window.location.assign(result.value.url);
    });
  };

  return { held, unclear, signInFor, secondsLeft, pending, lettingGo, form, refresh, pick, confirm, pay, letGo };
}
