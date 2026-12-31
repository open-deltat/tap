"use client";

import type { ReactNode } from "react";
import { Input } from "@open-deltat/examples/components/ui/input";
import { Label } from "@open-deltat/examples/components/ui/label";
import { MAX_LONG_ANSWER, MAX_SHORT_ANSWER, type Question } from "@open-deltat/examples/lib/booking-questions";
import { Field, TextArea } from "@/components/form-fields";
import { Select } from "@/components/search/fields";
import { cn } from "@/lib/utils";
import { fieldId, type GuestForm } from "./guest-form";

/** The email as this calendar asks for it, or nothing where it does not. */
export function EmailField({ form, label, placeholder, children }: { form: GuestForm; label: string; placeholder: string; children?: ReactNode }) {
  const { asked, typed, errors, setEmail } = form;
  if (asked.email === "none") return null;
  return (
    <Field id={fieldId("email")} label={asked.email === "required" ? label : `${label} (optional)`} error={errors.email} note={children}>
      {(described) => (
        <Input
          {...described}
          type="email"
          value={typed.email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder={placeholder}
          maxLength={254}
          autoComplete="email"
          className="h-11 sm:h-9"
        />
      )}
    </Field>
  );
}

export function NameField({ form, autoFocus = false }: { form: GuestForm; autoFocus?: boolean }) {
  return (
    <Field id={fieldId("name")} label="Your name" error={form.errors.name}>
      {(described) => (
        <Input
          {...described}
          value={form.typed.name}
          onChange={(e) => form.setName(e.target.value)}
          placeholder="So they know who is coming"
          maxLength={60}
          autoComplete="name"
          autoFocus={autoFocus}
          className="h-11 sm:h-9"
        />
      )}
    </Field>
  );
}

/** The owner's own questions. Their words are shown as text and nothing else. */
export function QuestionFields({ form }: { form: GuestForm }) {
  const { questions } = form.asked;
  if (questions.length === 0) return null;
  return (
    <>
      {questions.map((q) => (
        <QuestionField key={q.id} q={q} form={form} />
      ))}
      <p className="text-sm text-dt-ink-3">Only the owner sees your answers.</p>
    </>
  );
}

function QuestionField({ q, form }: { q: Question; form: GuestForm }) {
  const id = fieldId(q.id);
  const answer = form.typed.answers[q.id];
  const text = typeof answer === "string" ? answer : "";
  const set = (value: string | boolean) => form.setAnswer(q.id, value);
  const label = q.required ? q.label : `${q.label} (optional)`;
  const error = form.errors[q.id];

  if (q.kind === "yes_no") {
    return (
      <div role="group" aria-labelledby={`${id}-label`} aria-describedby={error ? `${id}-error` : undefined} className="flex flex-col gap-1.5">
        <Label id={`${id}-label`} asChild>
          <p className="leading-snug [overflow-wrap:anywhere]">{label}</p>
        </Label>
        <div className="flex gap-2">
          {[true, false].map((yes) => (
            <button
              key={String(yes)}
              id={yes ? id : undefined}
              type="button"
              aria-pressed={answer === yes}
              // A second press takes the answer back, which a question that may stay open needs.
              onClick={() => set(answer === yes ? "" : yes)}
              className={cn(
                "h-11 flex-1 rounded-md border px-4 text-sm font-medium transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:h-9",
                answer === yes ? "border-dt-ink bg-dt-ink text-dt-on-ink" : "border-dt-line-strong text-dt-ink hover:bg-dt-sunken",
                error && "border-destructive"
              )}
            >
              {yes ? "Yes" : "No"}
            </button>
          ))}
        </div>
        {error ? (
          <p id={`${id}-error`} className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <Field id={id} label={label} error={error}>
      {(described) => {
        switch (q.kind) {
          case "short_text":
            return <Input {...described} value={text} onChange={(e) => set(e.target.value)} maxLength={MAX_SHORT_ANSWER} className="h-11 sm:h-9" />;
          case "long_text":
            return <TextArea {...described} value={text} onChange={(e) => set(e.target.value)} maxLength={MAX_LONG_ANSWER} rows={3} />;
          case "number":
            return <Input {...described} value={text} onChange={(e) => set(e.target.value)} inputMode="decimal" maxLength={20} className="h-11 sm:h-9" />;
          case "phone":
            return <Input {...described} type="tel" value={text} onChange={(e) => set(e.target.value)} autoComplete="tel" maxLength={40} className="h-11 sm:h-9" />;
          case "choice":
            return (
              <Select {...described} value={text} onChange={(e) => set(e.target.value)}>
                <option value="">Pick one</option>
                {q.options.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </Select>
            );
        }
      }}
    </Field>
  );
}
