import { SessionSidebar } from "@/components/session-sidebar";
import { getMyBookings } from "@/app/actions/session";

// A persistent left sidebar shows the visitor's own bookings + a countdown to their auto-clear;
// each demo renders to its right.
export default async function DemosLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-full">
      <SessionSidebar first={await getMyBookings()} />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}
