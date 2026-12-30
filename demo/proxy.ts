import { NextResponse, type NextRequest } from "next/server";
import { NAME_PAGES, NAME_PAGE_HEADER, routeName } from "@open-deltat/examples/lib/name-address";
import { VISITOR_COOKIE, VISITOR_TTL_SECONDS } from "@open-deltat/examples/lib/visitor";
import { withFreshSession } from "@open-deltat/examples/lib/session-proxy";
import { liveRefreshDeps } from "@open-deltat/examples/lib/session-refresh-live";

// Three jobs before a page or server action runs: lead club.delt.at to its pages, give the demos a
// visitor id, and keep a signed-in person's session fresh (session-proxy.ts), so a server action such
// as a hold sees a live session.

const needsVisitor = (req: NextRequest): boolean => {
  const path = req.nextUrl.pathname;
  return (path === "/" || path === "/demos" || path.startsWith("/demos/")) && !req.cookies.get(VISITOR_COOKIE)?.value;
};

function giveVisitorId(request: NextRequest): (res: NextResponse) => void {
  if (!needsVisitor(request)) return () => {};
  const vid = crypto.randomUUID();
  // Set on the request too, so server actions in THIS first request already see it.
  request.cookies.set(VISITOR_COOKIE, vid);
  return (res) => {
    res.cookies.set(VISITOR_COOKIE, vid, { maxAge: VISITOR_TTL_SECONDS, path: "/", sameSite: "lax" });
  };
}

/**
 * The words on these pages are somebody else's. They are only ever shown as text; this is the second
 * lock: a picture, a form or a frame that got in anyway would lead nowhere.
 */
const NAME_PAGE_POLICY = "frame-ancestors 'none'; img-src 'self' data:; form-action 'self'; base-uri 'none'; object-src 'none'";

function asNamePage(request: NextRequest): (res: NextResponse) => void {
  request.headers.set(NAME_PAGE_HEADER, "1");
  return (res) => res.headers.set("Content-Security-Policy", NAME_PAGE_POLICY);
}

export async function proxy(req: NextRequest) {
  const { pathname, search } = req.nextUrl;
  const route = routeName(req.headers.get("host"), pathname);
  if (route.kind === "go") return NextResponse.redirect(route.to + search);
  const ofName = route.kind === "show" || pathname.startsWith(`/${NAME_PAGES}/`);
  return withFreshSession(
    req,
    await liveRefreshDeps(),
    ofName ? asNamePage : giveVisitorId,
    (request) => (route.kind === "show" ? NextResponse.rewrite(new URL(route.path + search, request.url), { request }) : NextResponse.next({ request }))
  );
}

export const config = {
  // The demos for the visitor id, and the pages of names. Anything else only when it carries a refresh
  // cookie (session-cookies.ts, either of its names), so a signed-out visitor's requests never pass
  // through here, or when the host has something in front of the site's own (name-address.ts).
  // "/:path*" leaves out the front page itself.
  matcher: [
    "/",
    "/demos/:path*",
    "/at/:path*",
    { source: "/", has: [{ type: "cookie", key: "dt_refresh" }] },
    { source: "/:path*", has: [{ type: "cookie", key: "dt_refresh" }] },
    { source: "/", has: [{ type: "cookie", key: "dt_refresh_all" }] },
    { source: "/:path*", has: [{ type: "cookie", key: "dt_refresh_all" }] },
    { source: "/", has: [{ type: "host", value: "[^.]+\\.[^.]+\\..+" }] },
    { source: "/:path*", has: [{ type: "host", value: "[^.]+\\.[^.]+\\..+" }] },
  ],
};
