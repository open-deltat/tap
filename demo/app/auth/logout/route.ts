import { NextResponse, type NextRequest } from "next/server";
import { ownSignIn } from "@open-deltat/examples/lib/own-sign-in-live";
import { ACCOUNT_COOKIE } from "@open-deltat/examples/lib/session-cookies";
import {
  CONTACT_COOKIE,
  PROFILE_COOKIE,
  REFRESH_COOKIE,
  SESSION_COOKIE,
} from "@open-deltat/examples/lib/auth-session";
import { siteOrigin } from "@open-deltat/examples/lib/public-base-url";

// POST only: signing out mutates state, so a GET would let a third-party <img> or link force a
// visitor to sign out (CSRF). The same-origin form + SameSite=Lax cookies make the POST safe.
export async function POST(req: NextRequest) {
  // Deleting a cookie takes it from this browser only. A copy of it would go on signing in.
  await ownSignIn()?.signOut(req.cookies.get(ACCOUNT_COOKIE)?.value ?? "");
  // The public origin: behind the proxy the request's own is localhost:3000.
  const res = NextResponse.redirect(new URL("/", siteOrigin(req.nextUrl.origin)), { status: 303 });
  res.cookies.delete(SESSION_COOKIE);
  res.cookies.delete(REFRESH_COOKIE);
  res.cookies.delete(PROFILE_COOKIE);
  res.cookies.delete(CONTACT_COOKIE);
  // Where the site is its own sign-in, this is what would let the next person in without a password.
  res.cookies.delete(ACCOUNT_COOKIE);
  res.cookies.delete(`${ACCOUNT_COOKIE}.sig`);
  return res;
}
