import Link from "next/link";
import { Button } from "@open-deltat/examples/components/ui/button";

const WHY = {
  approval: { text: "You approve each booking here, and what people ask you for is a time, not one thing on a plan. Let them book directly, then you can draw one.", tab: "settings", link: "Change it in Settings" },
  list: { text: "People pick from your list of people or rooms here, and a calendar has either a list or a plan. Take the list away first, then you can draw one.", tab: "people", link: "Go to the list" },
} as const;

/** Under the tab of the plan, on a calendar that cannot have one: why, and where to change that. */
export function NoPlan({ id, because }: { id: string; because: keyof typeof WHY }) {
  const { text, tab, link } = WHY[because];
  return (
    <div className="flex flex-col items-start gap-4 rounded-2xl border border-dashed border-dt-line-strong px-5 py-8">
      <p className="max-w-prose text-sm text-pretty text-dt-ink-2">{text}</p>
      <Button asChild variant="outline" className="h-11 sm:h-9">
        <Link href={`/dashboard/c/${id}?tab=${tab}`}>{link}</Link>
      </Button>
    </div>
  );
}
