import { DocHeader } from "@/components/doc-header";
import { Markdown } from "@/components/markdown";
import { JsonLd } from "@/components/json-ld";
import { docContent } from "@/lib/docs-content";
import { pageMetadata, techArticleLd, breadcrumbLd } from "@/lib/seo";

const SEO = {
  title: "Names, tickets and prices in your own database",
  description:
    "Δt keeps the time, your Postgres keeps the rest. A Drizzle schema to copy, with add-ons for tickets, payments, hires and more, that stays right when either side breaks halfway.",
  path: "/docs/guides/your-own-data",
};

export const metadata = pageMetadata({ ...SEO, ogType: "article" });

export default function YourOwnDataPage() {
  return (
    <article className="mx-auto max-w-3xl">
      <JsonLd
        graph={[
          techArticleLd(SEO),
          breadcrumbLd([
            { name: "Home", path: "/" },
            { name: "What is Δt", path: "/docs" },
            { name: "Your own data", path: "/docs/guides/your-own-data" },
          ]),
        ]}
      />
      <DocHeader title="Names, tickets and prices in your own database" path={SEO.path} />
      <Markdown>{docContent("guides/your-own-data")}</Markdown>
    </article>
  );
}
