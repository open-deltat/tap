import { DocHeader } from "@/components/doc-header";
import { Markdown } from "@/components/markdown";
import { JsonLd } from "@/components/json-ld";
import { docContent } from "@/lib/docs-content";
import { pageMetadata, techArticleLd, breadcrumbLd } from "@/lib/seo";

const SEO = {
  title: "Take your calendars with you",
  description:
    "Move from Google Calendar, Outlook, Apple Calendar or a booking system to Δt with the bookings already in it, and without the same hour being sold twice.",
  path: "/docs/guides/take-your-calendar",
};

export const metadata = pageMetadata({ ...SEO, ogType: "article" });

export default function TakeYourCalendarPage() {
  return (
    <article className="mx-auto max-w-3xl">
      <JsonLd
        graph={[
          techArticleLd(SEO),
          breadcrumbLd([
            { name: "Home", path: "/" },
            { name: "What is Δt", path: "/docs" },
            { name: "Take your calendars with you", path: "/docs/guides/take-your-calendar" },
          ]),
        ]}
      />
      <DocHeader title="Take your calendars with you" path={SEO.path} />
      <Markdown>{docContent("guides/take-your-calendar")}</Markdown>
    </article>
  );
}
