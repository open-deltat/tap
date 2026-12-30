"use client";

import { useRef, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ArrowDown, ArrowUp, ChevronRight, Loader2, Plus, Trash2 } from "lucide-react";
import { saveBookingRules } from "@open-deltat/examples/actions/my-bookables";
import { Button } from "@open-deltat/examples/components/ui/button";
import { Input } from "@open-deltat/examples/components/ui/input";
import { MAX_QUESTIONS, MAX_QUESTION_LENGTH, type FieldErrors, type QuestionKind } from "@open-deltat/examples/lib/booking-questions";
import { CEILINGS, changeRules, needsAccount } from "@open-deltat/examples/lib/booking-rules";
import type { BookableRecord } from "@open-deltat/examples/lib/public-bookables";
import { Field, TextArea, type Described } from "@/components/form-fields";
import { Select } from "@/components/search/fields";
import { cn } from "@/lib/utils";
import { changeOf, draftOf, newQuestion, NOTICE_UNITS, type NoticeUnit, type QuestionDraft, type RulesDraft } from "./rules-draft";

// Everything an owner decides about how people book, in one place: what every owner looks at first, and
// the limits folded away. Checked with the server's own schema, first on saving and then with every key.

const KINDS: Record<QuestionKind, string> = {
  short_text: "Short text",
  long_text: "Long text",
  number: "Number",
  phone: "Phone number",
  choice: "Choice from a list",
  yes_no: "Yes or no",
};

/** The rules that are folded away. One of them that is wrong opens the fold. */
const FOLDED = ["bookingsPerPerson", "bookingsPerDay", "bookingsPerWeek", "mostTogether", "holdsPerPerson", "cancel"];

const NOT_REACHED = { ok: false, error: "We could not reach the server. Try again." } as const;

const errorsIn = (record: BookableRecord, draft: RulesDraft): FieldErrors => {
  const checked = changeRules(record, changeOf(draft, record.floor !== null), Date.now());
  return checked.ok ? {} : checked.fields;
};

/** `nobodyCanBook` is why the rules as saved leave no time to book (neverBookable), or null. */
export function BookingRulesForm({ record, nobodyCanBook }: { record: BookableRecord; nobodyCanBook: string | null }) {
  const [draft, setDraft] = useState(() => draftOf(record));
  /** Once saving was refused, what is wrong is said while typing. Before that nobody is told off. */
  const [tried, setTried] = useState(false);
  const [unfolded, setUnfolded] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);

  const hasPlan = record.floor !== null;
  const errors = tried ? errorsIn(record, draft) : {};
  const set = (change: Partial<RulesDraft>) => setDraft((now) => ({ ...now, ...change }));

  const limitsPeople = draft.bookingsPerPerson.trim() !== "";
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
  const signsIn =
    draft.mode === "request" || needsAccount({ requireLoginToBook: draft.requireLoginToBook, priceCents: record.priceCents, rules: { bookingsPerPerson: limitsPeople ? 1 : null } });

  const save = () => {
    const wrong = errorsIn(record, draft);
    setTried(true);
    setRefusal(null);
    if (Object.keys(wrong).length > 0) {
      if (Object.keys(wrong).some((path) => FOLDED.some((name) => path.startsWith(name)))) setUnfolded(true);
      requestAnimationFrame(() => form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
      return;
    }
    start(async () => {
      const saved = await saveBookingRules(record.id, {
        mode: draft.mode,
        requireLoginToBook: draft.requireLoginToBook,
        change: changeOf(draft, hasPlan),
      }).catch(() => NOT_REACHED);
      if (!saved.ok) {
        setRefusal(saved.error);
        return;
      }
      // As the server has it: a new question has its id now.
      setDraft(draftOf(saved.value));
      setTried(false);
      toast.success("Saved. Bookings already made stay as they are.");
      router.refresh();
    });
  };

  const number = (name: "askWithinHours" | "aheadDays" | "cancelHours", described: Described) => (
    <Input {...described} inputMode="numeric" value={draft[name]} onChange={(e) => set({ [name]: e.target.value })} maxLength={6} className="h-11 w-24 sm:h-9" />
  );
  const limit = (name: "bookingsPerPerson" | "bookingsPerDay" | "bookingsPerWeek" | "mostTogether", label: string, note?: ReactNode, empty = "No limit") => (
    <Field id={`rule-${name}`} label={label} error={errors[name]} note={note}>
      {(described) => (
        <Input {...described} inputMode="numeric" value={draft[name]} onChange={(e) => set({ [name]: e.target.value })} placeholder={empty} maxLength={6} className="h-11 sm:h-9" />
      )}
    </Field>
  );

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
      {hasPlan ? null : (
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
      )}

      <Group legend="What people can book">
        {nobodyCanBook ? <p className="text-sm text-pretty text-destructive">{nobodyCanBook}</p> : null}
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

      <details open={unfolded} onToggle={(e) => setUnfolded(e.currentTarget.open)} className="group border-y border-dt-line">
        <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 rounded-md text-[15px] font-semibold text-dt-ink outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden">
          <ChevronRight aria-hidden className="size-4 text-dt-ink-3 transition-transform group-open:rotate-90 motion-reduce:transition-none" />
          Limits and cancelling
        </summary>
        <div className="flex flex-col gap-8 pt-2 pb-6">
          <Group legend="At most">
            {limit("bookingsPerPerson", "Bookings one person can have ahead", limitsPeople ? "People have to sign in, so that they can be counted." : undefined)}
            <div className="grid gap-4 sm:grid-cols-2">
              {limit("bookingsPerDay", "Bookings on one day")}
              {limit("bookingsPerWeek", "Bookings in one week")}
            </div>
            {hasPlan ? limit("mostTogether", "Tables or seats one person can have at the same time", "Left empty: a quarter of the plan, at least 2 and at most 10.", "A quarter of the plan") : null}
            <Field
              id="rule-holdsPerPerson"
              label="Times one person can reserve while they fill in the form"
              error={errors.holdsPerPerson}
              note={signsIn ? undefined : "Counted by account, so it does not reach people who book without signing in."}
            >
              {(described) => (
                <Select {...described} value={draft.holdsPerPerson} onChange={(e) => set({ holdsPerPerson: e.target.value })}>
                  {Array.from({ length: CEILINGS.holdsPerAccount }, (_, i) => (
                    <option key={i} value={i + 1}>
                      {i + 1}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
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
        </div>
      </details>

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
