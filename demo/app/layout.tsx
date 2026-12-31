import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { headers } from "next/headers";
import Script from "next/script";
import { ThemeProvider } from "next-themes";
import { Toaster } from "@open-deltat/examples/components/ui/sonner";
import { NavHeader } from "@/components/nav-header";
import { OwnHeader } from "@/components/own-site/header";
import { NAME_PAGE_HEADER } from "@open-deltat/examples/lib/name-address";
import { ownSite } from "@open-deltat/examples/lib/own-site";
import { authEnabled, getDisplayProfile } from "@open-deltat/examples/lib/auth-session";
import { limitSettings } from "@open-deltat/examples/lib/site-limits";
import { JsonLd } from "@/components/json-ld";
import { SiteUpdated } from "@/components/site-updated";
import { ANALYTICS_FILTER, ANALYTICS_FILTER_SCRIPT } from "@/lib/analytics";
import { SITE, TITLE_TEMPLATE, organizationLd, websiteLd, softwareApplicationLd } from "@/lib/seo";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

/** On somebody's own site every page carries their name, and nothing of ours. */
export function generateMetadata(): Metadata {
  const own = ownSite();
  return own ? { title: { default: own.name, template: `%s · ${own.name}` } } : metadata;
}

const metadata: Metadata = {
  metadataBase: new URL(SITE.url),
  title: {
    default: SITE.defaultTitle,
    template: TITLE_TEMPLATE,
  },
  description: SITE.description,
  applicationName: SITE.name,
  keywords: [
    "Δt",
    "deltat",
    "time allocation protocol",
    "TAP",
    "scheduling database",
    "booking database",
    "availability engine",
    "holds",
    "real-time scheduling",
    "AI agent scheduling",
    "voice agent appointment booking",
    "prevent double booking",
    "self-hostable",
  ],
  authors: [{ name: SITE.org, url: SITE.github }],
  creator: SITE.org,
  publisher: SITE.org,
  openGraph: {
    type: "website",
    siteName: SITE.name,
    title: SITE.defaultTitle,
    description: SITE.description,
    url: SITE.url,
    locale: "en_US",
    images: [{ url: "/opengraph-image", width: 1200, height: 630, alt: SITE.defaultTitle }],
  },
  twitter: {
    card: "summary_large_image",
    title: SITE.defaultTitle,
    description: SITE.description,
    images: ["/opengraph-image"],
  },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      "max-image-preview": "large",
      "max-snippet": -1,
      "max-video-preview": -1,
    },
  },
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // Nav display uses the cheap, display-only profile cookie, not a per-request token verification;
  // access control is enforced on /dashboard and the actions, which verify the real session.
  const profile = await getDisplayProfile();
  const own = ownSite();
  /** The page of a name on delt.at has a bar of its own (at/[name]/layout.tsx). */
  const ofName = !own && (await headers()).has(NAME_PAGE_HEADER);
  return (
    <html lang="en" data-limits={limitSettings(process.env)} suppressHydrationWarning>
      <body
        className={`${geistSans.variable} ${geistMono.variable} antialiased`}
      >
        <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
          <div className="flex h-[100dvh] flex-col">
            {own ? (
              <OwnHeader name={own.name} signIn={authEnabled()} profile={profile} />
            ) : ofName ? null : (
              <NavHeader authEnabled={authEnabled()} profile={profile} />
            )}
            <div className="flex-1 min-h-0">{children}</div>
          </div>
          <Toaster />
          <SiteUpdated />
        </ThemeProvider>
        {own || ofName ? null : <JsonLd graph={[organizationLd(), websiteLd(), softwareApplicationLd()]} />}
        {process.env.NODE_ENV === "production" && !own && !ofName && (
          <>
            <Script id="analytics-filter" strategy="beforeInteractive">
              {ANALYTICS_FILTER_SCRIPT}
            </Script>
            <Script
              defer
              src="https://analytics.sorzel.com/script.js"
              data-website-id="5a86f917-86a6-415d-a1d8-04a0fc5ec458"
              // A build started on somebody's own computer is no visit.
              data-domains="delt.at"
              data-before-send={ANALYTICS_FILTER}
            />
          </>
        )}
      </body>
    </html>
  );
}
