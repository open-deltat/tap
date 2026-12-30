import { DocHeader } from "@/components/doc-header";
import { Markdown } from "@/components/markdown";
import { JsonLd } from "@/components/json-ld";
import { docContent } from "@/lib/docs-content";
import { pageMetadata, techArticleLd, breadcrumbLd } from "@/lib/seo";

const SEO = {
  title: "Booking rules",
  description:
    "What an owner sets for each calendar: approval, how far ahead, limits per person and day, required email, own questions and until when guests can cancel.",
  path: "/docs/booking-rules",
};

export const metadata = pageMetadata({ ...SEO, ogType: "article" });

export default function BookingRulesPage() {
  return (
    <article className="mx-auto max-w-3xl">
      <JsonLd
        graph={[
          techArticleLd(SEO),
          breadcrumbLd([
            { name: "Home", path: "/" },
            { name: "What is Δt", path: "/docs" },
            { name: "Booking rules", path: "/docs/booking-rules" },
          ]),
        ]}
      />
      <DocHeader title="Booking rules" path={SEO.path} />
      <Markdown>{docContent("booking-rules")}</Markdown>
    </article>
  );
}
