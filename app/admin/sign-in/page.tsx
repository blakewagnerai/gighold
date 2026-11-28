// The sign-in page (GigHold A2.5, SPEC_ADDENDUM A2 §3): page header and an
// email and password form inside a card. A Server Component (no "use
// client"); the form posts to the signIn Server Action, and no Supabase
// client runs in the browser (A2 §2, decision 4).
//
// Public: proxy.ts lets /admin/sign-in through without a session.
// Markup: BWAI brand kit 1.1.0, examples/app.html.
import { PageHeader } from "../../ui/page-header";
import { signIn } from "./actions";

// signIn sends a failed attempt back here as /admin/sign-in?error=failed.
// Only this fixed message is ever shown; text from the URL is never rendered.
// One message for every kind of failure, so the page never says whether the
// email or the password was the wrong part.
const ERROR_MESSAGES: Record<string, string> = {
  failed: "Sign-in failed. Check your email and password and try again.",
};

// The same kit classes app/page.tsx uses for its form fields (Blake's M3.2
// decision: the kit has no form-field component, so existing kit classes go
// on native inputs). The string is repeated here because app/page.tsx does
// not export it.
const FIELD_CLASS =
  "bwai-inset bwai-focusable bwai-t-app-body w-full text-inherit scheme-dark";

// searchParams is a promise in this Next.js version, and reading it makes the
// page render on each request instead of once at build time.
// Source: node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/page.md
export default async function SignIn({
  searchParams,
}: PageProps<"/admin/sign-in">) {
  const { error } = await searchParams;
  // Object.hasOwn: only our own key matches, never an inherited one.
  const message =
    typeof error === "string" && Object.hasOwn(ERROR_MESSAGES, error)
      ? ERROR_MESSAGES[error]
      : undefined;

  return (
    <>
      <PageHeader
        title="Sign in"
        subtitle="For band members. Sign-ups are closed."
      />

      <section className="bwai-card">
        {/* Passing a Server Action to `action` makes the browser post the
            form's fields to it as FormData.
            Source: node_modules/next/dist/docs/01-app/02-guides/forms.md */}
        <form action={signIn} className="flex flex-col gap-4">
          {message ? (
            // The kit's danger badge carries a glyph and words, never color
            // alone. role="alert" has screen readers announce it.
            <p role="alert" className="bwai-status bwai-status--danger">
              {message}
            </p>
          ) : null}

          <div className="flex flex-col gap-2">
            <label className="bwai-card__label" htmlFor="email">
              Email
            </label>
            {/* autoComplete values tell a password manager which field is
                which. maxLength is a convenience; the real limits are
                checked in the signIn action. */}
            <input
              className={FIELD_CLASS}
              id="email"
              name="email"
              type="email"
              required
              maxLength={254}
              autoComplete="username"
            />
          </div>

          <div className="flex flex-col gap-2">
            <label className="bwai-card__label" htmlFor="password">
              Password
            </label>
            <input
              className={FIELD_CLASS}
              id="password"
              name="password"
              type="password"
              required
              maxLength={128}
              autoComplete="current-password"
            />
          </div>

          <div>
            <button type="submit" className="bwai-btn bwai-btn--primary">
              Sign in
            </button>
          </div>
        </form>
      </section>
    </>
  );
}
