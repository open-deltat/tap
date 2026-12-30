import type { ComponentProps, ReactNode } from "react";
import { Label } from "@open-deltat/examples/components/ui/label";
import { cn } from "@/lib/utils";

/** What ties a field to its note and to what is wrong with it. */
export interface Described {
  readonly id: string;
  readonly "aria-invalid": true | undefined;
  readonly "aria-describedby": string | undefined;
}

/** A label, its field, and under it what to know or what is wrong. */
export function Field({
  id,
  label,
  error,
  note,
  className,
  children,
}: {
  id: string;
  label: string;
  error: string | undefined;
  note?: ReactNode;
  className?: string;
  children: (described: Described) => ReactNode;
}) {
  const describedBy = [error && `${id}-error`, note && `${id}-note`].filter(Boolean).join(" ");
  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5", className)}>
      <Label htmlFor={id} className="block leading-snug [overflow-wrap:anywhere]">
        {label}
      </Label>
      {children({ id, "aria-invalid": error === undefined ? undefined : true, "aria-describedby": describedBy || undefined })}
      {error ? (
        <p id={`${id}-error`} className="text-sm text-pretty text-destructive">
          {error}
        </p>
      ) : null}
      {note ? (
        <div id={`${id}-note`} className="text-sm text-pretty text-dt-ink-2 [overflow-wrap:anywhere]">
          {note}
        </div>
      ) : null}
    </div>
  );
}

export function TextArea({ className, ...props }: ComponentProps<"textarea">) {
  return (
    <textarea
      className={cn(
        "border-input dark:bg-input/30 focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:border-destructive w-full min-w-0 rounded-md border bg-transparent px-3 py-2 text-base shadow-xs outline-none focus-visible:ring-[3px] md:text-sm",
        className
      )}
      {...props}
    />
  );
}
