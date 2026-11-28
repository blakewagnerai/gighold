// The session client (GigHold A2.4, SPEC_ADDENDUM A2 §3, §8, §10).
//
// Builds a Supabase client that acts as the signed-in person: it reads that
// person's session from the request's cookies, so row level security decides
// what each query returns (A2 §2, decision 5).
//
// Server-only: no Supabase client runs in the browser (A2 §2, decision 4).
// Importing this file from a Client Component fails the build.
//
// This module uses the PUBLISHABLE key. It never reads SUPABASE_SECRET_KEY
// and never imports lib/supabase.ts (the secret-key client, which bypasses
// row level security).
import "server-only";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";

/**
 * Returns a Supabase client for the current request, or null when
 * SUPABASE_URL or SUPABASE_PUBLISHABLE_KEY is unset or empty.
 *
 * FAILS CLOSED: null means "no client could be built", and every caller
 * treats that as "not signed in" (A2 §8). Pass `client !== null` to
 * decideAdminAccess in lib/adminAccess.ts as `settingsPresent`.
 *
 * Unlike getSupabase() in lib/supabase.ts, nothing is cached at module level.
 * That client carries no user, so one per process is fine. This one carries
 * one person's session, so it is built fresh on every call:
 *   "Always initialize the Supabase client inside the request handler, not
 *   at module level. Do not store the client or any user-specific state in a
 *   variable that persists between requests."
 * Source: https://supabase.com/docs/guides/auth/server-side/advanced-guide
 *   (Vercel Fluid compute)
 *
 * For use from Server Components and Server Actions. It is not for proxy.ts:
 * the proxy reads and writes cookies on the request and response objects,
 * not through next/headers (see the guide's lib/supabase/proxy.ts).
 */
export async function getSessionClient() {
  // Read at call time, not import time, so `npm run build` needs no
  // variables. `!value` is true for both undefined (unset) and "" (empty).
  // No NEXT_PUBLIC_ prefix: these names never reach the browser (A2 §10).
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) {
    return null;
  }

  // cookies() is async and must be awaited. getAll() reads the cookies the
  // browser sent. set(name, value, options) only works in a Server Function
  // or Route Handler: "Setting cookies is not supported during Server
  // Component rendering."
  // Source: node_modules/next/dist/docs/01-app/03-api-reference/04-functions/cookies.md
  //         https://nextjs.org/docs/app/api-reference/functions/cookies
  const cookieStore = await cookies();

  // createServerClient(supabaseUrl, supabaseKey, { cookies: { getAll, setAll } }).
  // The `cookies` block below is copied from the guide's Next.js
  // lib/supabase/server.ts. The guide differs in two places, both required
  // by the contract: it names the variables NEXT_PUBLIC_SUPABASE_URL and
  // NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, and it asserts they exist with `!`
  // instead of checking them.
  // Source: https://supabase.com/docs/guides/auth/server-side/creating-a-client
  //
  // setAll is called when the client signs someone in or out, or refreshes
  // an expiring session. Its second argument carries cache headers
  // (Cache-Control, Expires, Pragma). They cannot be set from here, so they
  // are unused, as in the guide; the proxy is the place that applies them.
  // Source: https://supabase.com/docs/guides/auth/server-side/advanced-guide
  //   (CDN and reverse proxy caching)
  return createServerClient(url, key, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet, _headers) {
        try {
          cookiesToSet.forEach(({ name, value, options }) =>
            cookieStore.set(name, value, options),
          );
        } catch {
          // The `setAll` method was called from a Server Component.
          // This can be ignored if you have a proxy refreshing
          // user sessions.
        }
      },
    },
  });
}
