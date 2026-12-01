import { DeltatMark } from "@/components/deltat-mark";
import { SITE } from "@/lib/seo";

const LINKS = [
  { href: "/docs", label: "Docs" },
  { href: "/tools", label: "Tools" },
  { href: SITE.github, label: "GitHub", external: true },
  { href: "https://www.npmjs.com/package/@open-deltat/mcp", label: "npm", external: true },
  { href: "https://crates.io/crates/deltat", label: "crates.io", external: true },
  { href: "/llms.txt", label: "llms.txt" },
  { href: "/contact", label: "Contact" },
  { href: "/impressum", label: "Impressum" },
] as const;

const COMPANY = { name: "Kardashev Catalyst", url: "https://kardashevcatalyst.com" } as const;

// The consumer apps are listed on the company site, so they are linked through it rather than one by one.
const MORE_FROM_US = [
  { href: "https://nisd2.eu/en", label: "nisd2.eu: NIS2 compliance for companies" },
  { href: COMPANY.url, label: "Our apps" },
] as const;

// German law wants the Impressum one click from every page a visitor reads, so every scrolling page
// (landing, docs, contact, Impressum) ends in this footer. Demos are full-screen apps and skip it.
export function SiteFooter() {
  return (
    <footer className="border-t border-dt-line">
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-5 py-10 text-[13px] text-dt-ink-3 sm:flex-row sm:items-center sm:justify-between sm:px-6">
        <div className="flex items-center gap-2.5">
          <DeltatMark size="sm" />
          <span>{SITE.headline}</span>
        </div>
        <nav className="flex flex-wrap gap-x-6 gap-y-2" aria-label="Footer">
          {LINKS.map((l) =>
            "external" in l ? (
              <a key={l.href} href={l.href} target="_blank" rel="noreferrer" className="hover:text-dt-ink">
                {l.label}
              </a>
            ) : (
              <a key={l.href} href={l.href} className="hover:text-dt-ink">
                {l.label}
              </a>
            )
          )}
        </nav>
      </div>
      <div className="border-t border-dt-line">
        <div className="mx-auto flex max-w-6xl flex-col gap-2 px-5 py-5 text-[13px] text-dt-ink-3 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <p>
            Made by{" "}
            <a href={COMPANY.url} target="_blank" rel="noreferrer" className="text-dt-ink-2 hover:text-dt-ink">
              {COMPANY.name}
            </a>
          </p>
          <nav className="flex flex-wrap items-center gap-x-6 gap-y-2" aria-label="More from Kardashev Catalyst">
            <span>More from us</span>
            {MORE_FROM_US.map((l) => (
              <a key={l.href} href={l.href} target="_blank" rel="noreferrer" className="hover:text-dt-ink">
                {l.label}
              </a>
            ))}
          </nav>
        </div>
      </div>
    </footer>
  );
}
