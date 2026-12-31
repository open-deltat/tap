import { cn } from "@open-deltat/shared/utils";

/** One ring around whatever somebody just took (amber) or gave back (green). Give it the change's id as its key. */
export function Ping({ changedBy }: { changedBy: number }) {
  if (changedBy === 0) return null;
  return <span aria-hidden className={cn("dt-ping pointer-events-none absolute inset-0 rounded-[inherit]", changedBy > 0 && "[--dt-ping:var(--dt-accent)]")} />;
}
