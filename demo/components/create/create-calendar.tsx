"use client";

import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ChevronDown, Loader2 } from "lucide-react";
import { createCalendar, type CreateField } from "@open-deltat/examples/actions/my-bookables";
import type { StartingPoint } from "@open-deltat/examples/lib/starting-points";
import { weekInWords } from "@open-deltat/examples/lib/weekly-hours";
import { WeekHoursEditor } from "@open-deltat/examples/components/week-hours-editor";
import { Button } from "@open-deltat/examples/components/ui/button";
import { formatPrice } from "@/components/booking/price";
import { PeopleFields } from "@/components/people/people-fields";
import { useOwnZone } from "@/lib/use-locale";
import { cn } from "@/lib/utils";
import { AgentMessage } from "./agent-message-block";
import { calendarInWords, createTask, EXAMPLE_CALENDAR } from "./agent-message";
import { BookingPreview } from "./booking-preview";
import { argsOf, EMPTY_DRAFT, nameOf, priceCentsOf, settingsOf, withSettings, zoneFor, type Settings } from "./draft";
import { forgetDraft, saveDraft, useDraft } from "./saved-draft";
import { StartCard, startCardClass, START_ROW } from "./start-card";

// Create a calendar without an agent: start from an example, change what you like, press once. What
// is sent is a create_calendar call, checked by the service that answers the agents too, so what may
// be entered is never decided here.

/** What the service allows, read from it by the page. */
export interface Limits {
  readonly slotMinutes: readonly number[];
  readonly nameLength: number;
  readonly currencies: readonly string[];
  readonly zones: readonly string[];
  readonly horizonDays: number;
}

interface Refusal {
  readonly error: string;
  readonly field: CreateField | null;
}

const RING = "outline-none focus-visible:ring-[3px] focus-visible:ring-dt-ink/20";
const CONTROL = cn(
  "h-11 min-w-0 rounded-xl border border-dt-line-strong bg-dt-surface px-3 text-base text-dt-ink transition-colors focus-visible:border-dt-ink aria-invalid:border-destructive sm:h-10 sm:text-sm",
  RING
);
const NUMBER = cn(CONTROL, "w-20 text-right tabular-nums");
/** Fields behind "Price and breaks", which opens when one of them is refused. */
const FOLDED: readonly CreateField[] = ["price", "buffer_minutes", "takes_meeting_requests"];
/** Sent as the example has them, without a field of their own to say so at. */
const UNSEEN: readonly CreateField[] = ["floor_plan", "display"];

export function CreateCalendar({
  points,
  signedIn,
  limits,
  siteHost,
  mcpUrl,
}: {
  points: readonly [StartingPoint, ...StartingPoint[]];
  signedIn: boolean;
  limits: Limits;
  siteHost: string;
  mcpUrl: string;
}) {
  const router = useRouter();
  const params = useSearchParams();
  const point = points.find((p) => p.id === params.get("from")) ?? points[0];
  const draft = useDraft();
  const settings = settingsOf(draft, point);
  const name = nameOf(draft, point);
  /** People pick a table, a person or a room, so there are no places to count and nobody to ask first. */
  const picksOne = point.plan !== null || settings.people !== null;
  const ownZone = useOwnZone();
  const zone = draft.timezone ?? zoneFor(ownZone, limits.zones);

  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [sending, setSending] = useState(false);
  const [hoursOpen, setHoursOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);

  // What was changed is another calendar than the one last sent, so it gets an id of its own.
  const keep = (next: typeof draft) => {
    setRefusal(null);
    saveDraft({ ...next, press: undefined });
  };
  const set = (changed: Partial<Settings>) => keep(withSettings(draft, point, changed));

  const show = (id: StartingPoint["id"]) => window.history.replaceState(null, "", `/new?from=${id}`);
  const startFrom = (id: StartingPoint["id"]) => {
    if (draft !== EMPTY_DRAFT) keep(draft);
    setRefusal(null);
    show(id);
  };

  // Back from signing in, which pressing the button asked for: finish what was pressed.
  const finishing = signedIn && params.has("create") && draft.press !== undefined && ownZone !== null && refusal === null;
  const working = sending || finishing;
  // Set at once, where `sending` waits for the next render and a second press could come before it.
  const busy = useRef(false);

  const refuse = (why: Refusal) => {
    busy.current = false;
    show(point.id);
    setRefusal(why);
    setSending(false);
    if (why.field === "weekly_hours") setHoursOpen(true);
    if (why.field && FOLDED.includes(why.field)) setMoreOpen(true);
  };

  const create = async () => {
    if (busy.current) return;
    busy.current = true;
    const press = draft.press ?? `${Date.now()}-${Math.random()}`;
    saveDraft({ ...draft, press });
    const answer = await createCalendar(argsOf(draft, point, zone), press).catch(() => null);
    if (answer === null) return refuse({ error: "The site did not answer. What you typed is still here, so try again.", field: null });
    switch (answer.kind) {
      case "refused":
        return refuse(answer);
      case "signed-out":
        // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- a route that leaves for the sign-in provider, which the router cannot follow
        window.location.assign(`/auth/login?returnTo=${encodeURIComponent(`/new?from=${point.id}&create`)}`);
        return;
      case "made":
        forgetDraft();
        router.push(`/dashboard/c/${answer.id}?new`);
    }
  };

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- create changes state only once the server has answered
    if (finishing) void create();
  });

  useEffect(() => {
    if (!refusal?.field) return;
    const field = document.getElementById(`new-${refusal.field}`);
    // In the middle, because the browser would call it seen while the button bar on a phone covers it.
    field?.scrollIntoView({ block: "center" });
    field?.focus({ preventScroll: true });
  }, [refusal]);

  // On a phone the chosen example can be out of sight at the end of the row.
  const chosen = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    chosen.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [point.id]);

  const errorOf = (field: CreateField) => (refusal?.field === field ? refusal.error : null);
  const invalid = (field: CreateField) =>
    refusal?.field === field ? { "aria-invalid": true, "aria-describedby": `new-${field}-error` } : {};
  const extras = [
    priceCentsOf(settings) ? formatPrice(priceCentsOf(settings), settings.currency) : null,
    Number(settings.freeAfter) > 0 ? `${settings.freeAfter} min break` : null,
    settings.asksFirst ? "you approve" : null,
  ].filter(Boolean);
  const send = (
    <>
      {refusal !== null && (refusal.field === null || UNSEEN.includes(refusal.field)) ? (
        <p role="alert" className="mb-3 text-sm text-pretty text-destructive">
          {refusal.error}
        </p>
      ) : null}
      <div className="flex items-center gap-2">
        {/* Beside the form on a wide screen, under it on a phone. */}
        <button type="button" onClick={() => document.getElementById("preview")?.scrollIntoView()} className={cn("h-12 rounded-full px-4 text-[15px] font-medium text-dt-ink-2 lg:hidden", RING)}>
          Preview
        </button>
        <Button type="submit" size="lg" disabled={working} className="h-12 min-w-0 flex-1 rounded-full px-7 text-[15px]">
          {working ? <Loader2 className="animate-spin motion-reduce:animate-none" /> : null}
          {working ? "Creating it" : signedIn ? "Create calendar" : "Sign in and create it"}
        </Button>
      </div>
    </>
  );

  return (
    <div className="flex flex-col gap-10">
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          setSending(true);
          setRefusal(null);
          void create();
        }}
        className="flex flex-col gap-5"
      >
        <div role="group" aria-label="Start from" className={cn(START_ROW, "sm:grid-cols-4 lg:grid-cols-7")}>
          {points.map((p) => (
            <button key={p.id} ref={p.id === point.id ? chosen : null} type="button" aria-pressed={p.id === point.id} onClick={() => startFrom(p.id)} className={startCardClass(p.id === point.id)}>
              <StartCard point={p} />
            </button>
          ))}
        </div>

        <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] lg:items-start">
          <div className="flex flex-col gap-5 rounded-3xl border border-dt-line bg-dt-surface p-5 shadow-dt-surface sm:p-6">
            <div>
              <label htmlFor="new-name" className="mb-1.5 block text-sm text-dt-ink-2">
                Name
              </label>
              <input
                id="new-name"
                value={name}
                maxLength={limits.nameLength}
                placeholder="Consultations"
                autoComplete="off"
                // The example's name is there to be typed over.
                onFocus={(e) => draft.name === undefined && e.target.select()}
                onChange={(e) => keep({ ...draft, name: e.target.value })}
                {...invalid("name")}
                className={cn(CONTROL, "w-full")}
              />
              <Problem field="name" text={errorOf("name")} />
              {draft.name === undefined && name !== "" ? <p className="pt-1.5 text-[13px] text-dt-ink-3">The example&apos;s name. Write your own here.</p> : null}
            </div>

            {settings.people ? (
              <div id="new-people_or_rooms" role="group" aria-labelledby="new-people-label" tabIndex={-1} className="outline-none">
                <p id="new-people-label" className="mb-1.5 text-sm text-dt-ink-2">
                  People or rooms
                </p>
                {settings.people.some((p) => point.args.people_or_rooms?.some((example) => example.name === p.name)) ? (
                  <p className="-mt-1 mb-2 text-[13px] text-dt-ink-3">These are examples. Write your own.</p>
                ) : null}
                <PeopleFields people={settings.people} week={settings.week} currency={settings.currency} onChange={(people) => set({ people })} />
                <Problem field="people_or_rooms" text={errorOf("people_or_rooms")} />
              </div>
            ) : null}

            <div className="divide-y divide-dt-line border-y border-dt-line">
              <Row field="slot_minutes" label="One booking lasts" error={errorOf("slot_minutes")}>
                <Select id="new-slot_minutes" value={settings.slotMinutes} onChange={(e) => set({ slotMinutes: Number(e.target.value) })} {...invalid("slot_minutes")}>
                  {limits.slotMinutes.map((m) => (
                    <option key={m} value={m}>
                      {m} minutes
                    </option>
                  ))}
                </Select>
              </Row>
              <Fold id="new-weekly_hours" label="Open" value={weekInWords(settings.week)} open={hoursOpen} onToggle={() => setHoursOpen(!hoursOpen)}>
                <WeekHoursEditor week={settings.week} onChange={(week) => set({ week })} />
              </Fold>
              {errorOf("weekly_hours") ? (
                <div className="pb-3">
                  <Problem field="weekly_hours" text={errorOf("weekly_hours")} />
                </div>
              ) : null}
              {picksOne ? null : (
                <Row field="capacity" label="Places at the same time" error={errorOf("capacity")}>
                  <input id="new-capacity" inputMode="numeric" value={settings.places} onChange={(e) => set({ places: e.target.value })} {...invalid("capacity")} className={NUMBER} />
                </Row>
              )}
              <Row field="timezone" label="Time zone" error={errorOf("timezone")}>
                <Select id="new-timezone" value={zone} onChange={(e) => keep({ ...draft, timezone: e.target.value })} {...invalid("timezone")}>
                  {[...new Set([zone, ...limits.zones])].sort().map((z) => (
                    <option key={z} value={z}>
                      {z.replaceAll("_", " ")}
                    </option>
                  ))}
                </Select>
              </Row>
              <Fold label={picksOne ? "Price and breaks" : "Price, breaks, approval"} value={extras.length > 0 ? extras.join(", ") : "None"} open={moreOpen} onToggle={() => setMoreOpen(!moreOpen)}>
                <div className="divide-y divide-dt-line border-t border-dt-line">
                  <Row field="price" label="Price for one booking" error={errorOf("price")}>
                    <span className="flex gap-2">
                      <input id="new-price" inputMode="decimal" value={settings.price} placeholder="Free" onChange={(e) => set({ price: e.target.value })} {...invalid("price")} className={NUMBER} />
                      <Select aria-label="Currency" value={settings.currency} onChange={(e) => set({ currency: e.target.value })}>
                        {limits.currencies.map((c) => (
                          <option key={c}>{c}</option>
                        ))}
                      </Select>
                    </span>
                  </Row>
                  <Row field="buffer_minutes" label="Break after each booking" error={errorOf("buffer_minutes")}>
                    <span className="flex items-center gap-2 text-sm text-dt-ink-2">
                      <input id="new-buffer_minutes" inputMode="numeric" value={settings.freeAfter} onChange={(e) => set({ freeAfter: e.target.value })} {...invalid("buffer_minutes")} className={NUMBER} />
                      minutes
                    </span>
                  </Row>
                  {picksOne ? null : (
                    <label className="flex min-h-16 cursor-pointer items-center justify-between gap-4 py-3 text-sm text-dt-ink-2">
                      I approve each booking first
                      <input id="new-takes_meeting_requests" type="checkbox" checked={settings.asksFirst} onChange={(e) => set({ asksFirst: e.target.checked })} className={cn("size-6 rounded accent-dt-ink", RING)} />
                    </label>
                  )}
                </div>
              </Fold>
            </div>

            <div className="sticky bottom-0 -mx-6 -mt-5 -mb-6 rounded-b-3xl bg-dt-surface px-6 py-5 max-lg:hidden">{send}</div>
          </div>

          <div id="preview" className="min-h-[29rem] scroll-mt-20 lg:sticky lg:top-6">
            {/* Which day it is there needs the visitor's zone, which only the browser knows. */}
            {ownZone === null ? null : (
              <BookingPreview
                address={`${siteHost}/b/…`}
                horizonDays={limits.horizonDays}
                name={name}
                timezone={zone}
                settings={settings}
                plan={point.plan}
              />
            )}
          </div>
        </div>

        <div className="sticky bottom-0 z-30 -mx-4 border-t border-dt-line bg-dt-surface px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:-mx-6 sm:px-6 lg:hidden">
          {send}
        </div>
      </form>

      {/* The example until the form is somebody's own calendar, then that one. */}
      <AgentMessage
        folded
        mcpUrl={mcpUrl}
        task={createTask(draft === EMPTY_DRAFT && !params.has("from") ? EXAMPLE_CALENDAR : calendarInWords(argsOf(draft, point, zone), point))}
      />
    </div>
  );
}

function Problem({ field, text }: { field: CreateField; text: string | null }) {
  return text ? (
    <p id={`new-${field}-error`} role="alert" className="pt-1.5 text-sm text-pretty text-destructive">
      {text}
    </p>
  ) : null;
}

function Row({ field, label, error, children }: { field: CreateField; label: string; error: string | null; children: ReactNode }) {
  return (
    <div className="py-3">
      <div className="flex items-center justify-between gap-4">
        <label htmlFor={`new-${field}`} className="text-sm text-dt-ink-2">
          {label}
        </label>
        {children}
      </div>
      <Problem field={field} text={error} />
    </div>
  );
}

/** With the arrow the opening rows have, where the browser's own sits against the border. */
const Select = (props: ComponentProps<"select">) => (
  <span className="relative min-w-0 max-w-56">
    <select {...props} className={cn(CONTROL, "w-full appearance-none truncate pr-9")} />
    <ChevronDown aria-hidden className="pointer-events-none absolute inset-y-0 right-3 my-auto size-4 text-dt-ink-3" />
  </span>
);

/** A row that shows its value and opens to change it. */
function Fold({ id, label, value, open, onToggle, children }: { id?: string; label: string; value: string; open: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <div className="py-3">
      <button id={id} type="button" aria-expanded={open} onClick={onToggle} className={cn("flex min-h-11 w-full items-center justify-between gap-4 rounded-lg text-left text-sm sm:min-h-10", RING)}>
        <span className="shrink-0 text-dt-ink-2">{label}</span>
        <span className="flex items-center gap-2 text-right font-medium text-dt-ink">
          {value}
          <ChevronDown className={cn("size-4 shrink-0 text-dt-ink-3 transition-transform duration-150 motion-reduce:transition-none", open && "rotate-180")} />
        </span>
      </button>
      {open ? <div className="pt-2">{children}</div> : null}
    </div>
  );
}
