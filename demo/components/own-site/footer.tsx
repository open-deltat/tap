import type { OwnSite } from "@open-deltat/examples/lib/own-site";
import { SITE } from "@/lib/seo";

/** The licence (AGPL-3.0, section 13) asks whoever runs this for others to offer them its source. */
export function OwnFooter({ legalNoticeUrl }: Pick<OwnSite, "legalNoticeUrl">) {
  const link = "inline-flex h-11 items-center hover:text-dt-ink sm:h-auto";
  return (
    <footer className="mt-auto flex flex-wrap items-center gap-x-6 gap-y-1 border-t border-dt-line pt-5 text-[13px] text-dt-ink-3">
      {legalNoticeUrl ? (
        <a href={legalNoticeUrl} className={link}>
          Legal notice
        </a>
      ) : null}
      <a href={SITE.github} target="_blank" rel="noreferrer" className={link}>
        Made with Δt, open source
      </a>
    </footer>
  );
}
