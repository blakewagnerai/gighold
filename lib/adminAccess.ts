// The one allow-or-deny decision for the admin screen (GigHold A2.4,
// SPEC_ADDENDUM A2 §8).
//
// Pure: no imports, no network call, no environment read. The proxy, the
// /admin page and the admin actions each fetch the session their own way,
// then pass what they learned to decideAdminAccess. That is what lets U4
// (tests/access.test.ts) test every branch without Supabase.
//
// Being allowed here means "signed in", nothing more. Which rows a person
// sees is the database's decision (A2 §5).

// What a caller learned from its session check.
//   - From getClaims() (proxy, page):  { userId: data?.claims?.sub, error }
//   - From getUser() (actions):        { userId: data.user?.id, error }
//   - null or undefined when no check could be made at all.
// Both fields are `unknown` on purpose: this function does not trust the
// caller's types, and checks at run time that the id really is a string.
export type SessionCheck =
  | { userId?: unknown; error?: unknown }
  | null
  | undefined;

// A "discriminated union": TypeScript only lets code read `userId` after it
// has checked `allow === true`, so a denied result can never carry an id.
export type AccessDecision =
  | { allow: true; userId: string }
  | { allow: false };

const DENY: AccessDecision = { allow: false };

/**
 * FAILS CLOSED. Allows only a verified, non-empty user id. Denies when:
 *   1. the Supabase settings are missing (SUPABASE_URL or
 *      SUPABASE_PUBLISHABLE_KEY unset or empty; the caller learns this from
 *      getSessionClient() returning null),
 *   2. the session check returned nothing,
 *   3. the session check returned any error, even alongside a user id,
 *   4. there is no user id, or it is not a string,
 *   5. the user id is empty or only whitespace.
 */
export function decideAdminAccess(input: {
  settingsPresent: boolean;
  check: SessionCheck;
}): AccessDecision {
  // `!== true` rather than `!value`: only the real boolean true passes.
  if (input.settingsPresent !== true) {
    return DENY;
  }

  const check = input.check;
  // `== null` (two equals signs) is true for both null and undefined.
  if (check == null) {
    return DENY;
  }

  // Any error at all. `!= null` is deliberate: an error value of "" or 0
  // would slip past a plain `if (check.error)`.
  if (check.error != null) {
    return DENY;
  }

  const userId = check.userId;
  if (typeof userId !== "string") {
    return DENY;
  }
  if (userId.trim() === "") {
    return DENY;
  }

  return { allow: true, userId };
}
