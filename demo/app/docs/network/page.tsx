import { DocHeader } from "@/components/doc-header";
import { Markdown } from "@/components/markdown";
import { JsonLd } from "@/components/json-ld";
import { docContent } from "@/lib/docs-content";
import { pageMetadata, techArticleLd, breadcrumbLd } from "@/lib/seo";

const SEO = {
  title: "The network",
  description:
    "How places on one server are found from searches on others: signed listings, a link from the place's own website as proof, and booking at the owner's server.",
  path: "/docs/network",
};

export const metadata = pageMetadata({ ...SEO, ogType: "article" });

export default function NetworkPage() {
  return (
    <article className="mx-auto max-w-3xl">
      <JsonLd
        graph={[
          techArticleLd(SEO),
          breadcrumbLd([
            { name: "Home", path: "/" },
            { name: "What is Δt", path: "/docs" },
            { name: "The network", path: SEO.path },
          ]),
        ]}
      />
      <DocHeader title="The network" path={SEO.path} />
      <Markdown>{docContent("network")}</Markdown>
    </article>
  );
}
