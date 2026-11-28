// The proxy's Supabase client (GigHold A2.5, SPEC_ADDENDUM A2 §3, §8).
//
// proxy.ts cannot use getSessionClient() from lib/supabaseSession.ts: that one
// reads and writes cookies through next/headers, which belongs to pages and
// Server Actions. A proxy holds the raw request and builds the response
// itself, so its client reads cookies from the request and writes them onto
// the response.
//
// Why the proxy has to write cookies at all: a Server Component cannot set a
// cookie, so when a session is about to expire the proxy is the place that
// refreshes it and hands the new cookies to both the page and the browser.
// Source: https://supabase.com/docs/guides/auth/server-side/creating-a-client
//   (Hook up proxy)
//
// Server-only, publishable key only. It never reads SUPABASE_SECRET_KEY.
import "server-only";
import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

/**
 * Builds a Supabase client for one request passing through the proxy, or
 * returns null when SUPABASE_URL or SUPABASE_PUBLISHABLE_KEY is unset or
 * empty.
 *
 * FAILS CLOSED, the same rule as getSessionClient(): null means "no client
 * could be built", and the proxy treats that as "not signed in" (A2 §8).
 *
 * Returns two things:
 *   - supabase: the client. The caller's very next step must be
 *     `await supabase.auth.getClaims()` (see proxy.ts).
 *   - getResponse(): the response to send on. It is a function, not a value,
 *     because setAll below REPLACES the response when it refreshes a session.
 *     A response captured before getClaims() ran would be the stale one,
 *     without the new cookies. Call it only after getClaims() has finished.
 *
 * Nothing is cached at module level: a new client on every request.
 *   "With Fluid compute, don't put this client in a global environment
 *   variable. Always create a new one on each request."
 * Source: https://supabase.com/docs/guides/auth/server-side/creating-a-client
 */
export function buildProxyClient(request: NextRequest) {
  // Read at call time. `!value` is true for both undefined (unset) and ""
  // (empty). No NEXT_PUBLIC_ prefix: these names never reach the browser
  // (A2 §10).
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) {
    return null;
  }

  // Everything from here to the end of createServerClient is copied from the
  // guide's lib/supabase/proxy.ts (updateSession). The guide differs in two
  // places, both required by the contract: it names the variables
  // NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, and it
  // asserts they exist with `!` instead of checking them.
  // Source: https://supabase.com/docs/guides/auth/server-side/creating-a-client
  //
  // NextResponse.next({ request }) means "carry on to the route", and passing
  // the request forwards its (possibly updated) cookies to the page.
  // Source: node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/proxy.md
  //   (NextResponse, Using Cookies)
  let supabaseResponse = NextResponse.next({
    request,
  });

  const supabase = createServerClient(url, key, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      // Called by the client when it refreshes or clears a session.
      //   1. request.cookies.set: so the page rendered after this proxy sees
      //      the new session and does not try to refresh it again.
      //   2. supabaseResponse.cookies.set: so the browser stores it.
      //   3. headers: Cache-Control, Expires and Pragma. A response that sets
      //      a session cookie must never be cached and served to someone else.
      // Source (headers): https://supabase.com/docs/guides/auth/server-side/advanced-guide
      //   (CDN and reverse proxy caching)
      setAll(cookiesToSet, headers) {
        cookiesToSet.forEach(({ name, value }) =>
          request.cookies.set(name, value),
        );
        supabaseResponse = NextResponse.next({
          request,
        });
        cookiesToSet.forEach(({ name, value, options }) =>
          supabaseResponse.cookies.set(name, value, options),
        );
        Object.entries(headers).forEach(([key, value]) =>
          supabaseResponse.headers.set(key, value),
        );
      },
    },
  });

  return {
    supabase,
    getResponse: () => supabaseResponse,
  };
}
