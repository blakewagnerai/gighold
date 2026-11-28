// Next.js 16 proxy: the session check at the front door of /admin
// (GigHold A2.5, SPEC_ADDENDUM A2 §3, §8). It replaces v1's Basic Auth check.
//
// It is the front door, not the only lock: the /admin page and every admin
// Server Action check again (A2 §8). The bundled doc says the same: "Always
// verify authentication and authorization inside each Server Function rather
// than relying on Proxy alone."
//
// File convention: proxy.ts in the project root, exporting a function named
// `proxy`. This replaces middleware.ts in Next.js 16.
// Source: node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/proxy.md
//         https://nextjs.org/docs/app/api-reference/file-conventions/proxy
//
// Runtime: no `runtime` export here on purpose. The same doc ("Runtime") says
// Proxy defaults to the Node.js runtime and that setting the `runtime` config
// option in a Proxy file throws an error.
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { decideAdminAccess, type SessionCheck } from "@/lib/adminAccess";
import { buildProxyClient } from "@/lib/supabaseProxy";

const SIGN_IN_PATH = "/admin/sign-in";

// The proxy function may be async when it awaits something.
// Source: proxy.md ("This function can be marked `async` if using `await` inside").
export async function proxy(request: NextRequest) {
  // The sign-in page is public (A2 §3). Its form posts to this same path (a
  // Server Action is a POST to the route it is used on; proxy.md, "Execution
  // order"), so the POST passes here too.
  // An exact match, not startsWith: /admin/sign-in-anything is still checked.
  if (request.nextUrl.pathname === SIGN_IN_PATH) {
    return NextResponse.next();
  }

  // null when SUPABASE_URL or SUPABASE_PUBLISHABLE_KEY is missing or empty.
  const built = buildProxyClient(request);

  // getClaims() comes straight after the client is built; the only thing in
  // between is the null check. The guide's rule:
  //   "Do not run code between createServerClient and
  //   supabase.auth.getClaims(). A simple mistake could make it very hard to
  //   debug issues with users being randomly logged out."
  // Source: https://supabase.com/docs/guides/auth/server-side/creating-a-client
  //
  // getClaims() verifies the token's signature and, when the token is close
  // to expiring, refreshes the session first (which is what calls setAll in
  // lib/supabaseProxy.ts). It reports a failure in `error` instead of
  // throwing; `data` is null when no one is signed in.
  // Source: https://supabase.com/docs/reference/javascript/auth-getclaims
  // The try/catch is for anything unexpected: a throw is treated as an error,
  // and an error means deny.
  let check: SessionCheck = null;
  if (built) {
    try {
      const { data, error } = await built.supabase.auth.getClaims();
      // `sub` (subject) is the JWT claim that holds the user's id.
      check = { userId: data?.claims?.sub, error };
    } catch {
      check = { error: "getClaims_threw" };
    }
  }

  // The one allow-or-deny decision (lib/adminAccess.ts). It fails closed.
  const decision = decideAdminAccess({
    settingsPresent: built !== null,
    check,
  });

  if (decision.allow && built) {
    // Allow: send on the response the client last built. It carries any
    // refreshed cookies and the no-cache headers.
    //   "Return the supabaseResponse object that setAll last built. An
    //   earlier response doesn't carry the refreshed cookies, so the user is
    //   signed out on the next request."
    // Source: https://supabase.com/docs/guides/auth/server-side/creating-a-client
    return built.getResponse();
  }

  // Deny: send the browser to the sign-in page. The address is built from a
  // constant; nothing from the request's path or query is kept.
  // Source: node_modules/next/dist/docs/01-app/03-api-reference/04-functions/next-response.md
  //   (redirect(): request.nextUrl can be modified, then passed to redirect)
  const signInUrl = request.nextUrl.clone();
  signInUrl.pathname = SIGN_IN_PATH;
  signInUrl.search = "";

  // Status 303 (See Other), not the default 307. A 307 makes the browser
  // repeat the request with the same method, so a POST to /admin with no
  // session would be replayed as a POST to /admin/sign-in. After a 303 the
  // browser always follows with a GET.
  // The second argument may be a status number:
  //   static redirect(url: string | NextURL | URL, init?: number | ResponseInit)
  // Source: node_modules/next/dist/server/web/spec-extension/response.d.ts
  //         https://developer.mozilla.org/en-US/docs/Web/API/Response/redirect_static
  const redirectResponse = NextResponse.redirect(signInUrl, 303);

  if (built) {
    // A redirect is a different response from the one the client built, so
    // copy the client's cookies and cache headers onto it. This matters when
    // a refresh failed and the client cleared the stale session cookies.
    //   "When you need to return a different response, copy the cookies and
    //   the cache headers onto it first"
    // Source: https://supabase.com/docs/guides/auth/server-side/creating-a-client
    const supabaseResponse = built.getResponse();
    supabaseResponse.cookies
      .getAll()
      .forEach((cookie) => redirectResponse.cookies.set(cookie));
    for (const header of ["cache-control", "expires", "pragma"]) {
      const value = supabaseResponse.headers.get(header);
      if (value) redirectResponse.headers.set(header, value);
    }
  }

  return redirectResponse;
}

// `:path*` means zero or more path segments, so this matches /admin itself and
// everything under it. The value must be a constant so Next.js can read it at
// build time.
// Source: proxy.md, "Matcher".
export const config = {
  matcher: "/admin/:path*",
};
