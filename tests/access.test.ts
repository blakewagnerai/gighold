// Unit test U4 (GigHold A2.4, SPEC_ADDENDUM A2 §11).
// The access decision function: every deny branch, and the one allow branch.
// No database, no network, no mocks, and no environment variables: the
// function under test is pure.

import { describe, expect, test } from "vitest";
import { decideAdminAccess } from "@/lib/adminAccess";

// Made-up ids in the shape of a Supabase user id (a UUID). Not real users.
const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";

// toEqual compares the whole object, so a denied result that also carried a
// user id would fail these tests.
const DENIED = { allow: false };

describe("U4: decideAdminAccess", () => {
  test("denies when the Supabase settings are missing, even with a verified user id", () => {
    expect(
      decideAdminAccess({
        settingsPresent: false,
        check: { userId: USER_A, error: null },
      }),
    ).toEqual(DENIED);
  });

  test("denies when the session check returned nothing", () => {
    expect(decideAdminAccess({ settingsPresent: true, check: null })).toEqual(DENIED);
    expect(decideAdminAccess({ settingsPresent: true, check: undefined })).toEqual(DENIED);
  });

  test("denies on any error, with or without a user id beside it", () => {
    const errors: unknown[] = [
      new Error("token did not verify"),
      { message: "session missing", status: 400 },
      "an error given as text",
      // Falsy values that are still "an error came back".
      "",
      0,
      false,
    ];
    for (const error of errors) {
      expect(
        decideAdminAccess({ settingsPresent: true, check: { error } }),
        `error alone: ${String(error)}`,
      ).toEqual(DENIED);
      expect(
        decideAdminAccess({ settingsPresent: true, check: { userId: USER_A, error } }),
        `error beside a user id: ${String(error)}`,
      ).toEqual(DENIED);
    }
  });

  test("denies when there is no verified user id", () => {
    // getClaims() can return { data: null, error: null }: no error, no user.
    expect(decideAdminAccess({ settingsPresent: true, check: {} })).toEqual(DENIED);
    expect(
      decideAdminAccess({ settingsPresent: true, check: { userId: undefined, error: null } }),
    ).toEqual(DENIED);
    expect(
      decideAdminAccess({ settingsPresent: true, check: { userId: null, error: null } }),
    ).toEqual(DENIED);
  });

  test("denies an empty or whitespace-only user id", () => {
    for (const userId of ["", " ", "\t\n  "]) {
      expect(
        decideAdminAccess({ settingsPresent: true, check: { userId, error: null } }),
        JSON.stringify(userId),
      ).toEqual(DENIED);
    }
  });

  test("denies a user id that is not a string", () => {
    const notStrings: unknown[] = [42, true, { id: USER_A }, [USER_A]];
    for (const userId of notStrings) {
      expect(
        decideAdminAccess({ settingsPresent: true, check: { userId, error: null } }),
        JSON.stringify(userId),
      ).toEqual(DENIED);
    }
  });

  test("allows only a verified, non-empty user id, and returns that id", () => {
    expect(
      decideAdminAccess({
        settingsPresent: true,
        check: { userId: USER_A, error: null },
      }),
    ).toEqual({ allow: true, userId: USER_A });

    // `error` left out entirely is the same as no error.
    expect(
      decideAdminAccess({ settingsPresent: true, check: { userId: USER_B } }),
    ).toEqual({ allow: true, userId: USER_B });
  });
});
