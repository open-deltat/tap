import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { isExampleEnabled, type ExampleId } from "@open-deltat/examples/config";
import { EXAMPLES } from "@open-deltat/examples/pages";
import { StageModeProvider } from "@open-deltat/examples/components/stage-mode";

// Bare, chrome-free renders of the featured examples, used inside the landing gallery's preview
// iframes (NavHeader hides itself on /embed; there's no session sidebar here). Same live component
// as the real page, so the preview IS the example; the stage's own title and caption are left out,
// so the card is the whole picture. Kept out of search: these are duplicate copies of the real
// demo pages.
export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

const EMBEDDABLE: readonly ExampleId[] = ["availability", "meet", "live", "gym"];

export default async function EmbedPage({ params }: { params: Promise<{ example: string }> }) {
  const { example } = await params;
  if (!isExampleEnabled(example) || !EMBEDDABLE.includes(example)) notFound();
  const Example = EXAMPLES[example];
  return (
    <StageModeProvider mode="bare">
      <Example />
    </StageModeProvider>
  );
}
