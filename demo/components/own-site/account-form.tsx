import type { ReactNode } from "react";
import { Input } from "@open-deltat/examples/components/ui/input";
import { Label } from "@open-deltat/examples/components/ui/label";
import { AmbientBackground } from "@/components/ambient-background";

// The frame and the fields of the sign-in pages. Plain forms, posted to server.ts (own-sign-in.ts),
// so they work before any script has loaded.

export function AccountCard({ title, error, children }: { title: string; error: string | null; children: ReactNode }) {
  return (
    <main className="mx-auto flex w-full max-w-md flex-col gap-5 px-4 py-12 sm:py-20">
      <AmbientBackground />
      <h1 className="text-balance text-[1.75rem] font-semibold tracking-[-0.02em] text-dt-ink [overflow-wrap:anywhere]">{title}</h1>
      {error ? (
        <p role="alert" className="rounded-xl bg-dt-held-soft px-3.5 py-2.5 text-[15px] text-dt-held-ink">
          {error}
        </p>
      ) : null}
      {children}
    </main>
  );
}

export const FORM = "flex flex-col gap-4 rounded-3xl border border-dt-line bg-dt-surface p-5 shadow-dt-surface sm:p-6";

const FIELDS = {
  name: { label: "Your name", type: "text", autoComplete: "name" },
  email: { label: "Email", type: "email", autoComplete: "username" },
  password: { label: "Password", type: "password", autoComplete: "current-password" },
  "new-password": { label: "Choose a password", type: "password", autoComplete: "new-password" },
} as const;

export function Field({ kind, minLength }: { kind: keyof typeof FIELDS; minLength?: number }) {
  const { label, type, autoComplete } = FIELDS[kind];
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={kind}>{label}</Label>
      <Input
        id={kind}
        name={kind === "new-password" ? "password" : kind}
        type={type}
        autoComplete={autoComplete}
        required
        minLength={minLength}
        maxLength={200}
        aria-describedby={minLength ? `${kind}-help` : undefined}
        className="h-11"
      />
      {minLength ? (
        <p id={`${kind}-help`} className="text-sm text-dt-ink-3">
          At least {minLength} characters
        </p>
      ) : null}
    </div>
  );
}
