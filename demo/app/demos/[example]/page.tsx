import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { isExampleEnabled } from "@open-deltat/examples/config";
import { enabledExamples } from "@open-deltat/examples/manifest";
import { EXAMPLES } from "@open-deltat/examples/pages";
import { readAskedTime, type SearchParams } from "@open-deltat/examples/lib/asked-time";
import { JsonLd } from "@/components/json-ld";
import { pageMetadata, webPageLd, breadcrumbLd } from "@/lib/seo";

function demoSeo(label: string, tagline: string, example: string) {
  return {
    title: `${label}: a live demo`,
    description: `${tagline}. An interactive demo running live on Δt, the open database for time.`,
    path: `/demos/${example}`,
  };
}

export async function generateMetadata({ params }: { params: Promise<{ example: string }> }): Promise<Metadata> {
  const { example } = await params;
  const meta = enabledExamples().find((e) => e.id === example);
  if (!meta) return {};
  return pageMetadata({ ...demoSeo(meta.label, meta.tagline, example), ogType: "article" });
}

interface DemoPageProps {
  params: Promise<{ example: string }>;
  searchParams: Promise<SearchParams>;
}

// One route for every example, keyed by id: the server reads what its first view shows and sends it along.
export default async function DemoPage({ params, searchParams }: DemoPageProps) {
  const { example } = await params;
  if (!isExampleEnabled(example)) notFound();
  const Example = EXAMPLES[example];
  const meta = enabledExamples().find((e) => e.id === example);
  const seo = meta ? demoSeo(meta.label, meta.tagline, example) : null;
  return (
    <>
      {seo && meta && (
        <JsonLd
          graph={[
            webPageLd(seo),
            breadcrumbLd([
              { name: "Home", path: "/" },
              { name: meta.label, path: `/demos/${example}` },
            ]),
          ]}
        />
      )}
      {/* The page's one h1, in the server HTML: the example draws its visible title only after it
          has connected, so without this a crawler that does not wait would find no heading. */}
      {seo && <h1 className="sr-only">{seo.title}</h1>}
      <Example asked={readAskedTime(await searchParams)} />
    </>
  );
}
