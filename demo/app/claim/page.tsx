import type { Metadata } from "next";
import { AmbientBackground } from "@/components/ambient-background";
import { Claim } from "@/components/claim/claim";

// What a link to take a calendar over opens. The server is told the code only once the page asks, and
// never in an address, so this page looks the same to it whatever the link.
export const metadata: Metadata = {
  title: "Take over a calendar",
  description: "Open the link you were sent.",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function ClaimPage() {
  return (
    <>
      <AmbientBackground />
      <Claim />
    </>
  );
}
