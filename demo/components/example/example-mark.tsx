import { cn } from "@/lib/utils";

/** On everything that belongs to the made-up business, wherever it shows. */
export const ExampleMark = ({ className }: { className?: string }) => (
  <span className={cn("inline-block shrink-0 rounded-full bg-dt-accent-soft px-2.5 py-0.5 text-[12px] font-medium text-dt-accent-ink", className)}>Example</span>
);
