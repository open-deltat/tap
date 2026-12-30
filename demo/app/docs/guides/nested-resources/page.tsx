import { DocHeader } from "@/components/doc-header";
import { Markdown } from "@/components/markdown";
import { JsonLd } from "@/components/json-ld";
import { docContent } from "@/lib/docs-content";
import { pageMetadata, techArticleLd, breadcrumbLd } from "@/lib/seo";

const SEO = {
  title: "Nested resources: practices, hotels, cinemas",
  description:
    "How to model a business as resources inside resources: a practice with doctors, a hotel with rooms. What opening hours, closures and bookings do between levels.",
  path: "/docs/guides/nested-resources",
};

export const metadata = pageMetadata({ ...SEO, ogType: "article" });

export default function NestedResourcesPage() {
  return (
    <article className="mx-auto max-w-3xl">
      <JsonLd
        graph={[
          techArticleLd(SEO),
          breadcrumbLd([
            { name: "Home", path: "/" },
            { name: "What is Δt", path: "/docs" },
            { name: "Nested resources", path: "/docs/guides/nested-resources" },
          ]),
        ]}
      />
      <DocHeader title="Nested resources" path={SEO.path} />
      <Markdown>{docContent("guides/nested-resources")}</Markdown>
    </article>
  );
}
