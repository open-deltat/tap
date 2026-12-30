import { DocHeader } from "@/components/doc-header";
import { Markdown } from "@/components/markdown";
import { JsonLd } from "@/components/json-ld";
import { docContent } from "@/lib/docs-content";
import { pageMetadata, techArticleLd, breadcrumbLd } from "@/lib/seo";

const SEO = {
  title: "Your own booking site",
  description:
    "Run your own booking site: sign-in, calendars and bookings on your own server with one setup command, https, backups, restore and updates. No account anywhere.",
  path: "/docs/self-host",
};

export const metadata = pageMetadata({ ...SEO, ogType: "article" });

export default function OwnBookingSitePage() {
  return (
    <article className="mx-auto max-w-3xl">
      <JsonLd
        graph={[
          techArticleLd(SEO),
          breadcrumbLd([
            { name: "Home", path: "/" },
            { name: "What is Δt", path: "/docs" },
            { name: "Your own booking site", path: SEO.path },
          ]),
        ]}
      />
      <DocHeader title="Your own booking site" path={SEO.path} />
      <Markdown>{docContent("self-host")}</Markdown>
    </article>
  );
}
