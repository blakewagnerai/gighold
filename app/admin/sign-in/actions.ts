"use server";
// Sign-in and sign-out (GigHold A2.5, SPEC_ADDENDUM A2 §2 decisions 3 and 4,
// §3). Both are Server Actions: no Supabase client runs in the browser.
//
// Every export of a "use server" file is a Server Action: it runs only on the
// server, and a <form action={...}> can call it.
// Source: node_modules/next/dist/docs/01-app/03-api-reference/01-directives/use-server.md
//   and node_modules/next/dist/docs/01-app/02-guides/forms.md

import { redirect } from "next/navigation";
import { getSessionClient } from "@/lib/supabaseSession";

// Fixed addresses. Neither action ever redirects to an address taken from
// the request (A2 §3), so there is nothing for an attacker to steer.
const SIGN_IN_PATH = "/admin/sign-in";
const SIGN_IN_FAILED_PATH = "/admin/sign-in?error=failed";
const ADMIN_PATH = "/admin";

// Limits checked before Supabase is called. 254 matches the booking form's
// email limit.
const EMAIL_MAX = 254;
const PASSWORD_MAX = 128;

// What goes in the server log for a failure: a short code or the error's
// class name. Never the message (it could repeat input), never the email,
// never the password.
// Supabase auth errors carry `code`, for example "invalid_credentials".
// Source: https://supabase.com/docs/guides/auth/debugging/error-codes
function errorType(err: unknown): string {
  if (err && typeof err === "object") {
    const code = (err as { code?: unknown }).code;
    if (typeof code === "string" && code !== "") return code;
  }
  if (err instanceof Error) return err.name;
  return "unknown";
}

// Signs a band member in with email and password, then sends them to /admin.
// Any failure at all goes back to the sign-in page with one fixed code, so
// the page shows one message and never says which part was wrong.
export async function signIn(formData: FormData): Promise<void> {
  // Read only these two fields. FormData values can be a string or a File,
  // so each is checked to be a string.
  const rawEmail = formData.get("email");
  const rawPassword = formData.get("password");

  // The email is trimmed. The password is used exactly as typed.
  const email = typeof rawEmail === "string" ? rawEmail.trim() : "";
  const password = typeof rawPassword === "string" ? rawPassword : "";

  // Empty or oversized input is rejected here; Supabase is not called.
  const inputOk =
    email.length > 0 &&
    email.length <= EMAIL_MAX &&
    password.length > 0 &&
    password.length <= PASSWORD_MAX;

  let signedIn = false;

  if (inputOk) {
    try {
      // null when SUPABASE_URL or SUPABASE_PUBLISHABLE_KEY is missing or
      // empty. That is a failed sign-in like any other (fails closed).
      const supabase = await getSessionClient();
      if (!supabase) {
        console.error("signIn failed", { errorType: "settings_missing" });
      } else {
        // On success the client stores the session by calling setAll in
        // lib/supabaseSession.ts, which sets the session cookies. That works
        // here because a Server Action may set cookies.
        // supabase-js reports a failure in `error` instead of throwing. The
        // error does not say whether the account is missing or the password
        // is wrong, and neither does this action.
        // Source: https://supabase.com/docs/reference/javascript/auth-signinwithpassword
        // Source: https://supabase.com/docs/guides/getting-started/tutorials/with-nextjs
        //   (app/login/actions.ts: signInWithPassword from a Server Action)
        const { error } = await supabase.auth.signInWithPassword({
          email,
          password,
        });
        if (error) {
          console.error("signIn failed", { errorType: errorType(error) });
        } else {
          signedIn = true;
        }
      }
    } catch (err) {
      console.error("signIn failed", { errorType: errorType(err) });
    }
  }

  // redirect() works by throwing a special error, so it must sit outside the
  // try block; inside, the catch above would treat it as a failure.
  // Source: node_modules/next/dist/docs/01-app/03-api-reference/04-functions/redirect.md
  //   "redirect throws an error so it should be called outside the try block"
  if (!signedIn) {
    redirect(SIGN_IN_FAILED_PATH);
  }
  redirect(ADMIN_PATH);
}

// Signs the current person out, then sends them to the sign-in page whatever
// happened. Nothing calls this yet; the Sign out button arrives in A2.6.
export async function signOut(): Promise<void> {
  try {
    const supabase = await getSessionClient();
    if (!supabase) {
      console.error("signOut failed", { errorType: "settings_missing" });
    } else {
      // No argument means scope "global": it ends this person's sessions on
      // every device, not only this browser (Blake's decision, A2.5).
      //   "the default scope is 'global'. This signs the user out of every
      //   device they are currently signed in on"
      // With that scope, if Supabase cannot be reached the call returns an
      // error and the session cookies stay in place.
      // Source: https://supabase.com/docs/reference/javascript/auth-signout
      const { error } = await supabase.auth.signOut();
      if (error) {
        console.error("signOut failed", { errorType: errorType(error) });
      }
    }
  } catch (err) {
    console.error("signOut failed", { errorType: errorType(err) });
  }

  // Outside the try block, for the same reason as in signIn.
  // Source: node_modules/next/dist/docs/01-app/03-api-reference/04-functions/redirect.md
  redirect(SIGN_IN_PATH);
}
