import { Client } from "pg";

/**
 * Runs `fn` inside a transaction that is always rolled back, so a database
 * test leaves nothing behind. The client is always closed, so the test
 * process can exit (CLAUDE.md rule 14).
 *
 * Postgres vs T-SQL: after any error inside a transaction, Postgres rejects
 * every further statement until ROLLBACK (or ROLLBACK TO SAVEPOINT). A test
 * that expects an error and then wants to keep querying needs a SAVEPOINT.
 */
export async function withRollback<T>(
  fn: (client: Client) => Promise<T>,
): Promise<T> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    // Name the variable, never its value.
    throw new Error(
      "DATABASE_URL is not set. Add it to .env.local (names are in .env.example).",
    );
  }

  // The connection string is used exactly as given: no ssl or sslmode added.
  // Source: https://node-postgres.com/apis/client (new Client, connectionString)
  const client = new Client({ connectionString });
  try {
    // Source: https://node-postgres.com/apis/client#clientconnect
    await client.connect();
    // Source: https://node-postgres.com/apis/client#clientquery
    await client.query("BEGIN");
    try {
      return await fn(client);
    } finally {
      // Runs whether fn returned or threw.
      await client.query("ROLLBACK");
    }
  } finally {
    // Runs even if connect, BEGIN or ROLLBACK failed.
    // Source: https://node-postgres.com/apis/client#clientend
    await client.end();
  }
}

/**
 * Makes the current transaction act as a signed-in person (GigHold A2.3).
 * Two things change, and both last only until the transaction ends, so
 * withRollback's ROLLBACK undoes them:
 *   1. the request's JWT claims say who is calling: sub = userId,
 *      role = authenticated. auth.uid() reads the sub claim.
 *   2. permission checks run as the `authenticated` role, so the grants and
 *      the row level security policies of migration 0003 apply.
 *
 * Source: https://supabase.com/docs/guides/database/postgres/testing-row-level-security
 *   "`set local role` and `request.jwt.claim.sub` set the role and user each
 *   assertion runs as, the way a signed-in user's request does."
 * Source: https://supabase.com/docs/guides/database/postgres/row-level-security
 *   auth.uid() "Returns the ID of the user making the request" and "returns
 *   null for any request whose JWT has no sub claim".
 *
 * Difference from those pages (told to Blake at A2.3): their examples set the
 * single-claim setting `request.jwt.claim.sub`. This helper sets the whole
 * claims object, `request.jwt.claims`, as JSON with sub and role, which is
 * what the A2.3 prompt asks for. Neither page shows the body of auth.uid(),
 * so that it reads the JSON setting is from memory. Step 3 below checks it:
 * if auth.uid() does not come back as userId, this throws instead of letting
 * a test read zero rows for the wrong reason.
 *
 * Source: https://www.postgresql.org/docs/17/functions-admin.html#FUNCTIONS-ADMIN-SET
 *   set_config(setting_name, new_value, is_local): "If is_local is true, the
 *   new value will only apply during the current transaction." It is the
 *   function form of SET LOCAL, used here because SET cannot take a $1
 *   parameter.
 * Source: https://www.postgresql.org/docs/17/sql-set-role.html
 *
 * T-SQL: the role switch is like EXECUTE AS USER = '...'; the claims are like
 * sp_set_session_context, except that they end with the transaction.
 */
export async function actAsUser(client: Client, userId: string): Promise<void> {
  // 1. The claims. Parameterized: the id never goes into the SQL text.
  await client.query(`select set_config('request.jwt.claims', $1, true)`, [
    JSON.stringify({ sub: userId, role: "authenticated" }),
  ]);
  // 2. The role.
  await client.query("SET LOCAL ROLE authenticated");
  // 3. Self-check, run as the signed-in person.
  const check = await client.query<{ role: string; uid: string | null }>(
    `select current_user::text as role, auth.uid()::text as uid`,
  );
  const { role, uid } = check.rows[0];
  if (role !== "authenticated" || uid !== userId) {
    throw new Error(
      `actAsUser: expected role authenticated and a matching auth.uid(); got role ${role}, auth.uid() ${uid === null ? "null" : "different"}.`,
    );
  }
}

/**
 * Returns the current transaction to the role the connection logged in as
 * (the table owner), and clears the claims. Lets a test set rows up as
 * owner, act as a person, then inspect as owner, all in one transaction.
 *
 * Source: https://www.postgresql.org/docs/17/sql-set-role.html
 *   "SET ROLE NONE sets the current user identifier to the current session
 *   user identifier". LOCAL keeps it transaction-scoped like the rest.
 * T-SQL: REVERT.
 */
export async function actAsOwner(client: Client): Promise<void> {
  await client.query("SET LOCAL ROLE NONE");
  await client.query(`select set_config('request.jwt.claims', '', true)`);
}
