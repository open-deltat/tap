"use client";

import { useRef, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ArrowDown, ArrowUp, ChevronDown, Loader2, Plus, Trash2 } from "lucide-react";
import { saveBookingRules } from "@open-deltat/examples/actions/my-bookables";
import { Button } from "@open-deltat/examples/components/ui/button";
import { Input } from "@open-deltat/examples/components/ui/input";
import { MAX_QUESTIONS, MAX_QUESTION_LENGTH, type FieldErrors, type QuestionKind } from "@open-deltat/examples/lib/booking-questions";
import { CEILINGS, DEFAULT_RULES, changeRules, personLimit } from "@open-deltat/examples/lib/booking-rules";
import { mostTogetherAt } from "@open-deltat/examples/lib/floor-plan";
import { isListed, isPlace } from "@open-deltat/examples/lib/place-times";
import type { BookableRecord } from "@open-deltat/examples/lib/public-bookables";
import { Field, TextArea, type Described } from "@/components/form-fields";
import { Select } from "@/components/search/fields";
import { cn } from "@/lib/utils";
import { changeOf, draftOf, moreRules, newQuestion, NOTICE_UNITS, shownFromStart, type Limit, type MoreRule, type NoticeUnit, type QuestionDraft, type RulesDraft } from "./rules-draft";

// Everything an owner decides about how people book, in one place: the rules most owners look at,
// and the rest behind "more" until it is set. Checked with the server's own schema, first on saving and
// then with every key.

const KINDS: Record<QuestionKind, string> = {
  short_text: "Short text",
  long_text: "Long text",
  number: "Number",
  phone: "Phone number",
  choice: "Choice from a list",
  yes_no: "Yes or no",
};

/** What "more" says is behind it. */
const MORE_IN_WORDS = [
  ["mode", "approval"],
  ["requireLoginToBook", "sign-in"],
  ["bookingsPerDay", "limits"],
  ["bookingsPerWeek", "limits"],
] as const satisfies readonly (readonly [MoreRule, string])[];

const NOT_REACHED = { ok: false, error: "We could not reach the server. Try again." } as const;

export function BookingRulesForm({ record, turnoverMinutes }: { record: BookableRecord; turnoverMinutes: number }) {
  const [draft, setDraft] = useState(() => draftOf(record));
  /** Once saving was refused, what is wrong is said while typing. Before that nobody is told off. */
  const [tried, setTried] = useState(false);
  /** Only ever more: a limit somebody empties stays where it is until the page is loaded again. */
  const [shown, setShown] = useState(() => shownFromStart(record));
  /** Of its own, because whoever types a 10 has typed a 1 first. */
  const [isSeveral, setIsSeveral] = useState(() => isPlace(record) && mostTogetherAt(record) > 1);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);
  const more = useRef<HTMLDivElement>(null);

  const possible = moreRules(record.floor !== null);
  const hidden = MORE_IN_WORDS.filter(([name]) => possible.includes(name) && !shown.includes(name));
  const errorsIn = (draft: RulesDraft): FieldErrors => {
    const checked = changeRules({ ...record, turnoverMinutes }, changeOf(draft, shown).change, Date.now());
    return checked.ok ? {} : checked.fields;
  };
  const errors = tried ? errorsIn(draft) : {};
  const set = (change: Partial<RulesDraft>) => setDraft((now) => ({ ...now, ...change }));

  const limitsPeople = draft.perPersonKind === "own";
  const usualPerPerson = personLimit(DEFAULT_RULES);
  const paid = (record.priceCents ?? 0) > 0;
  /** Why people sign in whatever the owner ticks. */
  const signInBecause =
    draft.mode === "request"
      ? "People always sign in to ask you for a time."
      : paid
        ? "This calendar has a price, so people always sign in to book."
        : limitsPeople
          ? "You limit the bookings of each person, so people always sign in. Without an account nobody can be counted."
          : null;

  const save = () => {
    const wrong = errorsIn(draft);
    setTried(true);
    setRefusal(null);
    if (Object.keys(wrong).length > 0) {
      requestAnimationFrame(() => form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
      return;
    }
    start(async () => {
      const saved = await saveBookingRules(record.id, changeOf(draft, shown)).catch(() => NOT_REACHED);
      if (!saved.ok) {
        setRefusal(saved.error);
        return;
      }
      // As the server has it: a new question has its id now.
      setDraft(draftOf(saved.value));
      setIsSeveral(isPlace(saved.value) && mostTogetherAt(saved.value) > 1);
      setTried(false);
      toast.success("Saved. Bookings already made stay as they are.");
      router.refresh();
    });
  };

  const number = (name: "askWithinHours" | "aheadDays" | "cancelHours" | "bookingsPerPerson", described: Described) => (
    <Input {...described} inputMode="numeric" value={draft[name]} onChange={(e) => set({ [name]: e.target.value })} maxLength={6} className="h-11 w-24 sm:h-9" />
  );
  const limit = (name: Limit, label: string, { note, empty = "No limit", className }: { note?: ReactNode; empty?: string; className?: string } = {}) =>
    shown.includes(name) ? (
      <Field id={`rule-${name}`} label={label} error={errors[name]} note={note} className={className}>
        {(described) => (
          <Input {...described} inputMode="numeric" value={draft[name]} onChange={(e) => set({ [name]: e.target.value })} placeholder={empty} maxLength={6} className="h-11 sm:h-9" />
        )}
      </Field>
    ) : null;

  return (
    <form
      ref={form}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (!pending) save();
      }}
      className="flex max-w-xl flex-col gap-8"
    >
      <Group legend="What people can book">
        <Choice name="ahead" value="days" now={draft.aheadKind} onPick={() => set({ aheadKind: "days" })} label="The next days, counted from today" />
        {draft.aheadKind === "days" ? (
          <Field id="rule-ahead.days" label="Days ahead" error={errors["ahead.days"]} className="pl-7">
            {(described) => number("aheadDays", described)}
          </Field>
        ) : null}
        <Choice name="ahead" value="dates" now={draft.aheadKind} onPick={() => set({ aheadKind: "dates" })} label="Only between two dates" />
        {draft.aheadKind === "dates" ? (
          <div className="grid gap-4 pl-7 sm:grid-cols-2">
            <Field id="rule-ahead.from" label="First day" error={errors["ahead.from"]}>
              {(described) => <Input {...described} type="date" value={draft.aheadFrom} onChange={(e) => set({ aheadFrom: e.target.value })} className="h-11 sm:h-9" />}
            </Field>
            <Field id="rule-ahead.to" label="Last day" error={errors["ahead.to"]} note={`Never more than ${CEILINGS.daysAhead} days from today.`}>
              {(described) => <Input {...described} type="date" value={draft.aheadTo} onChange={(e) => set({ aheadTo: e.target.value })} className="h-11 sm:h-9" />}
            </Field>
          </div>
        ) : null}
        <Field id="rule-noticeMinutes" label="How long before the start booking ends" error={errors.noticeMinutes} note="0 means people can book until it starts.">
          {(described) => (
            <div className="flex gap-2">
              <Input {...described} inputMode="decimal" value={draft.notice} onChange={(e) => set({ notice: e.target.value })} maxLength={6} className="h-11 w-24 sm:h-9" />
              <div className="w-36">
                <Select
                  aria-label="Unit"
                  value={draft.noticeUnit}
                  onChange={(e) => {
                    const unit = Object.keys(NOTICE_UNITS).find((name): name is NoticeUnit => name === e.target.value);
                    if (unit) set({ noticeUnit: unit });
                  }}
                >
                  {Object.keys(NOTICE_UNITS).map((unit) => (
                    <option key={unit} value={unit}>
                      {unit}
                    </option>
                  ))}
                </Select>
              </div>
            </div>
          )}
        </Field>
      </Group>

      <Group legend="How many bookings one person can have ahead">
        <Choice name="perPerson" value="usual" now={draft.perPersonKind} onPick={() => set({ perPersonKind: "usual" })} label={usualPerPerson === null ? "Any number" : `${usualPerPerson}, as usual on this site`}>
          {usualPerPerson !== null && signInBecause === null && !draft.requireLoginToBook ? "Only people who sign in are counted." : null}
        </Choice>
        <Choice name="perPerson" value="own" now={draft.perPersonKind} onPick={() => set({ perPersonKind: "own" })} label="Another number" />
        {limitsPeople ? (
          <Field id="rule-bookingsPerPerson" label="Bookings" error={errors.bookingsPerPerson} note="People have to sign in, so that they can be counted." className="pl-7">
            {(described) => number("bookingsPerPerson", described)}
          </Field>
        ) : null}
        {usualPerPerson !== null || draft.perPersonKind === "none" ? (
          <Choice name="perPerson" value="none" now={draft.perPersonKind} onPick={() => set({ perPersonKind: "none" })} label="No limit" />
        ) : null}
      </Group>

      <Group legend="Guests can cancel by themselves">
        <Choice name="cancel" value="always" now={draft.cancelKind} onPick={() => set({ cancelKind: "always" })} label="Until it starts" />
        <Choice name="cancel" value="until" now={draft.cancelKind} onPick={() => set({ cancelKind: "until" })} label="Until some hours before" />
        {draft.cancelKind === "until" ? (
          <Field id="rule-cancel.hours" label="Hours before the start" error={errors["cancel.hours"]} className="pl-7">
            {(described) => number("cancelHours", described)}
          </Field>
        ) : null}
        <Choice name="cancel" value="never" now={draft.cancelKind} onPick={() => set({ cancelKind: "never" })} label="Never, they ask me" />
        <p className="text-sm text-pretty text-dt-ink-2">You can always cancel. Bookings already made keep the rule they were made under.</p>
      </Group>

      <Group legend="What people tell you">
        <Field
          id="rule-email"
          label="Email address"
          error={errors.email}
          note={
            draft.email === "none"
              ? "They get no confirmation by email either."
              : draft.email === "required"
                ? "This makes sure that an address is typed. Nobody checks that it is theirs."
                : undefined
          }
        >
          {(described) => (
            <Select {...described} value={draft.email} onChange={(e) => set({ email: e.target.value === "required" ? "required" : e.target.value === "none" ? "none" : "optional" })}>
              <option value="none">Not asked for</option>
              <option value="optional">They may leave one</option>
              <option value="required">They have to give one</option>
            </Select>
          )}
        </Field>
        <QuestionsEditor questions={draft.questions} errors={errors} onChange={(questions) => set({ questions })} />
      </Group>

      {isPlace(record) ? (
        <Group legend="In one booking">
          <label className="flex min-h-11 cursor-pointer items-start gap-3 py-2 sm:min-h-0 sm:py-1">
            <input
              type="checkbox"
              checked={isSeveral}
              onChange={(e) => {
                setIsSeveral(e.target.checked);
                // Empty is what the site takes: one person or room, and several tables or seats.
                set({ mostTogether: e.target.checked ? (isListed(record) ? "2" : "") : isListed(record) ? "" : "1" });
              }}
              className="accent-primary mt-0.5 size-4 shrink-0"
            />
            <span className="text-sm font-medium">{isListed(record) ? "People can book several people or rooms together" : "People can book several tables or seats together"}</span>
          </label>
          {isSeveral
            ? limit("mostTogether", "At most", {
                empty: String(mostTogetherAt({ rules: DEFAULT_RULES, floor: record.floor })),
                className: "w-24 pl-7 sm:w-40",
              })
            : null}
        </Group>
      ) : null}

      {shown.some((name) => name !== "mostTogether") ? (
        <div ref={more} tabIndex={-1} className="flex flex-col gap-8 outline-none">
          {shown.includes("mode") ? (
            <Group legend="When somebody picks a time">
              <Choice name="mode" value="instant" now={draft.mode} onPick={() => set({ mode: "instant" })} label="It is booked at once" />
              <Choice name="mode" value="request" now={draft.mode} onPick={() => set({ mode: "request" })} label="I approve each one first">
                Nothing is reserved while you decide.
              </Choice>
              <Choice name="mode" value="soon" now={draft.mode} onPick={() => set({ mode: "soon" })} label="I approve only what starts soon">
                Everything later is booked at once.
              </Choice>
              {draft.mode === "soon" ? (
                <Field id="rule-askWithinHours" label="Hours before the start in which I approve" error={errors.askWithinHours} className="pl-7">
                  {(described) => number("askWithinHours", described)}
                </Field>
              ) : null}
              {paid && draft.mode !== "instant" ? (
                <p className="text-sm text-pretty text-dt-ink-2">Nothing is charged here for what you approve. Agree with the guest how they pay you.</p>
              ) : null}
            </Group>
          ) : null}
          {shown.includes("requireLoginToBook") ? (
            <Group legend="Who can book">
              <label className={cn("flex min-h-11 items-start gap-3 py-2 sm:min-h-0 sm:py-1", signInBecause === null && "cursor-pointer")}>
                <input
                  type="checkbox"
                  checked={signInBecause !== null || draft.requireLoginToBook}
                  disabled={signInBecause !== null}
                  onChange={(e) => set({ requireLoginToBook: e.target.checked })}
                  className="accent-primary mt-0.5 size-4 shrink-0"
                />
                <span className="flex flex-col gap-0.5">
                  <span className="text-sm font-medium">Only people who sign in</span>
                  <span className="text-sm text-pretty text-dt-ink-2">{signInBecause ?? "Everybody can see the free times either way."}</span>
                </span>
              </label>
            </Group>
          ) : null}
          {shown.includes("bookingsPerDay") || shown.includes("bookingsPerWeek") ? (
            <Group legend="At most">
              <div className="grid gap-4 sm:grid-cols-2">
                {limit("bookingsPerDay", "Bookings on one day")}
                {limit("bookingsPerWeek", "Bookings in one week")}
              </div>
            </Group>
          ) : null}
        </div>
      ) : null}

      {hidden.length > 0 ? (
        <button
          type="button"
          onClick={() => {
            setShown(possible);
            // The button is gone then, and a keyboard would start again at the top of the page.
            requestAnimationFrame(() => more.current?.focus());
          }}
          className="flex min-h-12 cursor-pointer items-center gap-2 rounded-md border-y border-dt-line text-left text-[15px] text-dt-ink-2 outline-none hover:text-dt-ink focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          <ChevronDown aria-hidden className="size-4 shrink-0 text-dt-ink-3" />
          <span>
            <span className="font-semibold text-dt-ink">More rules</span>: {[...new Set(hidden.map(([, word]) => word))].join(", ")}
          </span>
        </button>
      ) : null}

      <div className="flex flex-col gap-2">
        <Button type="submit" disabled={pending} className="h-11 w-fit sm:h-9">
          {pending ? <Loader2 className="animate-spin motion-reduce:animate-none" /> : null}
          Save booking rules
        </Button>
        {Object.keys(errors).length > 0 ? (
          <p role="alert" className="text-sm text-destructive">
            Not saved. Look at the fields marked in red.
          </p>
        ) : refusal ? (
          <p role="alert" className="text-sm text-pretty text-destructive">
            Not saved. {refusal}
          </p>
        ) : null}
      </div>
    </form>
  );
}

function QuestionsEditor({ questions, errors, onChange }: { questions: readonly QuestionDraft[]; errors: FieldErrors; onChange: (questions: readonly QuestionDraft[]) => void }) {
  const change = (key: string, next: Partial<QuestionDraft>) => onChange(questions.map((q) => (q.key === key ? { ...q, ...next } : q)));
  const move = (from: number, to: number) => {
    const moved = questions[from];
    if (moved) onChange(questions.toSpliced(from, 1).toSpliced(to, 0, moved));
  };
  return (
    <div className="flex flex-col gap-3">
      {questions.map((q, i) => {
        const at = `questions.${i}`;
        const optionsError = Object.entries(errors).find(([path]) => path.startsWith(`${at}.options`))?.[1];
        return (
          <fieldset key={q.key} className="flex min-w-0 flex-col gap-4 rounded-lg border border-dt-line-strong p-4">
            <legend className="sr-only">Question {i + 1}</legend>
            <Field id={`rule-${at}.label`} label={`Question ${i + 1}`} error={errors[`${at}.label`]}>
              {(described) => (
                <Input
                  {...described}
                  value={q.label}
                  onChange={(e) => change(q.key, { label: e.target.value })}
                  placeholder="Any allergies?"
                  maxLength={MAX_QUESTION_LENGTH}
                  className="h-11 sm:h-9"
                />
              )}
            </Field>
            <Field id={`rule-${at}.kind`} label="Answer" error={errors[`${at}.kind`]}>
              {(described) => (
                <Select
                  {...described}
                  value={q.kind}
                  onChange={(e) => {
                    const kind = Object.keys(KINDS).find((name): name is QuestionKind => name === e.target.value);
                    if (kind) change(q.key, { kind });
                  }}
                >
                  {Object.entries(KINDS).map(([kind, name]) => (
                    <option key={kind} value={kind}>
                      {name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            {q.kind === "number" ? (
              <div className="grid grid-cols-2 gap-4">
                {(["min", "max"] as const).map((end) => (
                  <Field key={end} id={`rule-${at}.${end}`} label={end === "min" ? "Smallest (optional)" : "Largest (optional)"} error={errors[`${at}.${end}`]}>
                    {(described) => <Input {...described} inputMode="decimal" value={q[end]} onChange={(e) => change(q.key, { [end]: e.target.value })} maxLength={11} className="h-11 sm:h-9" />}
                  </Field>
                ))}
              </div>
            ) : null}
            {q.kind === "choice" ? (
              <Field id={`rule-${at}.options`} label="Choices, one on each line" error={optionsError}>
                {(described) => <TextArea {...described} rows={4} value={q.options} onChange={(e) => change(q.key, { options: e.target.value })} />}
              </Field>
            ) : null}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm sm:min-h-9">
                <input type="checkbox" checked={q.required} onChange={(e) => change(q.key, { required: e.target.checked })} className="accent-primary size-4" />
                They have to answer
              </label>
              <div className="flex">
                {i > 0 ? (
                  <Button type="button" variant="ghost" size="icon" className="size-11 sm:size-9" aria-label={`Move question ${i + 1} up`} onClick={() => move(i, i - 1)}>
                    <ArrowUp />
                  </Button>
                ) : null}
                {i < questions.length - 1 ? (
                  <Button type="button" variant="ghost" size="icon" className="size-11 sm:size-9" aria-label={`Move question ${i + 1} down`} onClick={() => move(i, i + 1)}>
                    <ArrowDown />
                  </Button>
                ) : null}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-11 sm:size-9"
                  aria-label={`Remove question ${i + 1}`}
                  onClick={() => onChange(questions.filter((other) => other.key !== q.key))}
                >
                  <Trash2 />
                </Button>
              </div>
            </div>
          </fieldset>
        );
      })}
      {questions.length < MAX_QUESTIONS ? (
        <Button type="button" variant="outline" className="h-11 w-fit sm:h-9" onClick={() => onChange([...questions, newQuestion()])}>
          <Plus /> {questions.length === 0 ? "Ask a question of your own" : "Ask another question"}
        </Button>
      ) : (
        <p className="text-sm text-dt-ink-2">{MAX_QUESTIONS} questions are the most.</p>
      )}
      {questions.length > 0 ? (
        <p className="text-sm text-pretty text-dt-ink-2">Only you see the answers. Ask for what you need, and never for a password, a card number or an identity number.</p>
      ) : null}
    </div>
  );
}

function Group({ legend, children }: { legend: string; children: ReactNode }) {
  return (
    <fieldset className="flex min-w-0 flex-col gap-3">
      <legend className="mb-3 text-[15px] font-semibold text-dt-ink">{legend}</legend>
      {children}
    </fieldset>
  );
}

function Choice<T extends string>({ name, value, now, onPick, label, children }: { name: string; value: T; now: T; onPick: () => void; label: string; children?: ReactNode }) {
  return (
    <label className="flex min-h-11 cursor-pointer items-start gap-3 py-2 sm:min-h-0 sm:py-0.5">
      <input type="radio" name={name} value={value} checked={now === value} onChange={onPick} className="accent-primary mt-0.5 size-4 shrink-0" />
      <span className="flex flex-col gap-0.5">
        <span className="text-sm font-medium">{label}</span>
        {children ? <span className="text-sm text-pretty text-dt-ink-2">{children}</span> : null}
      </span>
    </label>
  );
}
