import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import type { Client } from "pg";
import { actAsOwner, actAsUser, withRollback } from "./db";

// Database tests D8-D11 (SPEC_ADDENDUM.md A2 section 11), GigHold A2.3.
// They prove migration 0003_bands_and_rls.sql: the four SELECT policies, the
// two *_as_member functions, and the grants to the authenticated role.
//
// Every test runs inside withRollback (tests/db.ts): BEGIN, the test body,
// then always ROLLBACK and close the client. The users, memberships, bookings
// and webhook events each test creates never persist.
//
// The pattern in every test:
//   1. as the owner (the role the connection logs in as), create the rows
//   2. actAsUser(client, id): become a signed-in person
//   3. actAsOwner(client): step back to check what really happened
// Step 3 matters because a signed-in person cannot see another band's
// booking at all, so only the owner can show that it was left unchanged.
//
// Postgres vs T-SQL: see the notes at the top of tests/db.d1-d7.test.ts
// (SQLSTATE codes, the aborted transaction after an error, SAVEPOINT).
// The small helpers below repeat ones in that file; they are not exported
// there, and A2.3 may not edit it.

const TIMEOUT_MS = 15_000; // a slow first connection to the remote pooler
const CAPTURE_BEFORE = "2030-01-08T00:00:00Z";

// The two band rows that migration 0003 inserted. No test creates a band.
const BAND_A = "00000000-0000-4000-8000-000000000001";
const BAND_B = "00000000-0000-4000-8000-000000000002";

/**
 * Creates one auth.users row and returns its id. The id is generated here and
 * the email is built from it at run time, so no address is written in the
 * repo (A2 section 4).
 * Source: https://supabase.com/docs/guides/database/postgres/testing-row-level-security
 *   "insert into auth.users (id, email) values (...)" inside begin ... rollback.
 * SPEC_ADDENDUM A2 section 14 lists "the hosted postgres role can insert into
 * auth.users" as from memory. If this INSERT is refused, do not work around
 * it: tell Blake the SQLSTATE and the message.
 */
async function createUser(client: Client): Promise<string> {
  const id = randomUUID();
  const email = `${id}@example.com`;
  // Source: https://node-postgres.com/apis/client#clientquery (text, values)
  await client.query(`insert into auth.users (id, email) values ($1, $2)`, [
    id,
    email,
  ]);
  return id;
}

async function addMember(
  client: Client,
  userId: string,
  bandId: string,
): Promise<void> {
  await client.query(
    `insert into public.band_members (user_id, band_id) values ($1, $2)`,
    [userId, bandId],
  );
}

/**
 * Inserts one booking for the given band and returns its id. Naming band_id
 * works only because the caller is the table owner; amount_cents and status
 * come from the column defaults.
 */
async function insertBooking(client: Client, bandId: string): Promise<string> {
  const result = await client.query<{ id: string }>(
    `insert into public.bookings
       (customer_name, customer_email, event_date, band_id)
     values ($1, $2, $3, $4)
     returning id`,
    ["Test Customer", "test.customer@example.com", "2030-01-01", bandId],
  );
  return result.rows[0].id;
}

/**
 * A booking brought to 'authorized' the legal way, as D3 does: the event the
 * webhook sends, through public.apply_stripe_event. That call also writes the
 * stripe_events row, so each booking comes with its own webhook event.
 * The event and PaymentIntent ids carry a random part so they cannot collide
 * with a real row.
 */
type AuthorizedBooking = {
  bookingId: string;
  eventId: string;
  paymentIntentId: string;
};

async function insertAuthorizedBooking(
  client: Client,
  bandId: string,
): Promise<AuthorizedBooking> {
  const bookingId = await insertBooking(client, bandId);
  const suffix = randomUUID();
  const eventId = `evt_test_${suffix}`;
  const paymentIntentId = `pi_test_${suffix}`;
  const result = await client.query<{ outcome: string }>(
    `select public.apply_stripe_event($1, $2, $3::uuid, $4, $5::timestamptz) as outcome`,
    [
      eventId,
      "payment_intent.amount_capturable_updated",
      bookingId,
      paymentIntentId,
      CAPTURE_BEFORE,
    ],
  );
  expect(result.rows[0].outcome).toBe("processed");
  return { bookingId, eventId, paymentIntentId };
}

/** Reads a booking's status. Call it as the owner. */
async function readStatus(client: Client, bookingId: string): Promise<string> {
  const result = await client.query<{ status: string }>(
    `select status from public.bookings where id = $1`,
    [bookingId],
  );
  return result.rows[0].status;
}

/** Calls one of the two member functions and returns what it returned. */
async function callAsMember(
  client: Client,
  fn: "begin_capture_as_member" | "begin_cancel_as_member",
  bookingId: string,
): Promise<string | null> {
  // fn is one of two fixed names, never outside input.
  const result = await client.query<{ pi: string | null }>(
    `select public.${fn}($1::uuid) as pi`,
    [bookingId],
  );
  return result.rows[0].pi;
}

/** Reads the SQLSTATE from a thrown value (see tests/db.d1-d7.test.ts). */
function sqlState(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code: unknown }).code;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
}

/** Awaits a query that must fail, then checks the SQLSTATE and the message. */
async function expectPgError(
  query: Promise<unknown>,
  code: string,
  message: RegExp,
): Promise<void> {
  let caught: unknown;
  try {
    await query;
  } catch (error) {
    caught = error;
  }
  expect(caught, "the statement should have failed").toBeInstanceOf(Error);
  expect(sqlState(caught)).toBe(code);
  expect((caught as Error).message).toMatch(message);
}

// ---------------------------------------------------------------------------
// D8: the policies
// ---------------------------------------------------------------------------

// Both reads ask for both bands' rows by id. Row level security does not
// raise an error for a row you may not see: it leaves the row out, as if a
// WHERE clause had been added. So "cannot read" shows up as a missing row.
// Reads are filtered to this test's own ids, so other data cannot matter.
test(
  "D8: a member of band A reads band A's booking and event, not band B's",
  async () => {
    await withRollback(async (client) => {
      const memberA = await createUser(client);
      await addMember(client, memberA, BAND_A);
      const a = await insertAuthorizedBooking(client, BAND_A);
      const b = await insertAuthorizedBooking(client, BAND_B);

      await actAsUser(client, memberA);

      const bookings = await client.query<{ id: string }>(
        `select id from public.bookings where id = any($1::uuid[])`,
        [[a.bookingId, b.bookingId]],
      );
      expect(bookings.rows.map((row) => row.id)).toEqual([a.bookingId]);

      const events = await client.query<{ id: string }>(
        `select id from public.stripe_events where id = any($1::text[])`,
        [[a.eventId, b.eventId]],
      );
      expect(events.rows.map((row) => row.id)).toEqual([a.eventId]);
    });
  },
  TIMEOUT_MS,
);

// ---------------------------------------------------------------------------
// D9, D10: the member functions
// ---------------------------------------------------------------------------

// The second half is also the proof for SPEC_ADDENDUM A2 section 14's "from
// memory" item: auth.uid() gives the caller's id inside a security definer
// function, even though the function body runs as its owner.
test(
  "D9: begin_capture_as_member is NULL for another band's booking, and captures your own",
  async () => {
    await withRollback(async (client) => {
      const memberA = await createUser(client);
      await addMember(client, memberA, BAND_A);
      const a = await insertAuthorizedBooking(client, BAND_A);
      const b = await insertAuthorizedBooking(client, BAND_B);

      // Band B's booking: NULL, and nothing changed.
      await actAsUser(client, memberA);
      expect(
        await callAsMember(client, "begin_capture_as_member", b.bookingId),
      ).toBeNull();
      await actAsOwner(client);
      expect(await readStatus(client, b.bookingId)).toBe("authorized");

      // Their own band's booking: the PaymentIntent id, and capture_pending.
      await actAsUser(client, memberA);
      expect(
        await callAsMember(client, "begin_capture_as_member", a.bookingId),
      ).toBe(a.paymentIntentId);
      await actAsOwner(client);
      expect(await readStatus(client, a.bookingId)).toBe("capture_pending");
    });
  },
  TIMEOUT_MS,
);

// The count is over the whole table on purpose: with no membership row, the
// bookings policy matches nothing, whatever else the table holds.
// count(*) is bigint in Postgres, which node-postgres returns as a string;
// the ::int cast makes it a number.
test(
  "D10: a signed-in person with no membership reads no bookings and gets NULL from both functions",
  async () => {
    await withRollback(async (client) => {
      const stranger = await createUser(client);
      const a = await insertAuthorizedBooking(client, BAND_A);

      await actAsUser(client, stranger);

      const count = await client.query<{ n: number }>(
        `select count(*)::int as n from public.bookings`,
      );
      expect(count.rows[0].n).toBe(0);

      expect(
        await callAsMember(client, "begin_capture_as_member", a.bookingId),
      ).toBeNull();
      expect(
        await callAsMember(client, "begin_cancel_as_member", a.bookingId),
      ).toBeNull();

      await actAsOwner(client);
      expect(await readStatus(client, a.bookingId)).toBe("authorized");
    });
  },
  TIMEOUT_MS,
);

// ---------------------------------------------------------------------------
// D11: the grants
// ---------------------------------------------------------------------------

// The member CAN read this booking (D8), so neither refusal is row level
// security hiding the row. Each is a missing grant: authenticated holds
// SELECT on bookings and nothing else, and no EXECUTE on begin_capture
// (migration 0001 revoked it; 0003 grants only the two *_as_member functions).
// Each expected error gets its own SAVEPOINT, as in D7b. Both savepoints are
// taken after actAsUser, so rolling back to them keeps the role and claims.
test(
  "D11: a signed-in member cannot UPDATE bookings or call begin_capture directly",
  async () => {
    await withRollback(async (client) => {
      const memberA = await createUser(client);
      await addMember(client, memberA, BAND_A);
      const a = await insertAuthorizedBooking(client, BAND_A);

      await actAsUser(client, memberA);

      await client.query("SAVEPOINT before_denied_update");
      await expectPgError(
        client.query(
          `update public.bookings set status = 'canceled' where id = $1`,
          [a.bookingId],
        ),
        "42501",
        /permission denied for table bookings/,
      );
      await client.query("ROLLBACK TO SAVEPOINT before_denied_update");

      await client.query("SAVEPOINT before_denied_call");
      await expectPgError(
        client.query(`select public.begin_capture($1::uuid) as pi`, [
          a.bookingId,
        ]),
        "42501",
        /permission denied for function begin_capture/,
      );
      await client.query("ROLLBACK TO SAVEPOINT before_denied_call");

      await actAsOwner(client);
      expect(await readStatus(client, a.bookingId)).toBe("authorized");
    });
  },
  TIMEOUT_MS,
);
