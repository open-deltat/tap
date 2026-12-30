import { DocHeader } from "@/components/doc-header";
import { Markdown } from "@/components/markdown";
import { JsonLd } from "@/components/json-ld";
import { docContent } from "@/lib/docs-content";
import { pageMetadata, techArticleLd, breadcrumbLd } from "@/lib/seo";

const SEO = {
  title: "Bring your calendar over",
  description:
    "Move from Google Calendar, Outlook, Apple Calendar or a booking system to Δt with the bookings already in it, and without the same hour being sold twice.",
  path: "/docs/guides/bring-your-calendar",
};

export const metadata = pageMetadata({ ...SEO, ogType: "article" });

export default function BringYourCalendarPage() {
  return (
    <article className="mx-auto max-w-3xl">
      <JsonLd
        graph={[
          techArticleLd(SEO),
          breadcrumbLd([
            { name: "Home", path: "/" },
            { name: "What is Δt", path: "/docs" },
            { name: "Bring your calendar over", path: "/docs/guides/bring-your-calendar" },
          ]),
        ]}
      />
      <DocHeader title="Bring your calendar over" path={SEO.path} />
      <Markdown>{docContent("guides/bring-your-calendar")}</Markdown>
    </article>
  );
}
