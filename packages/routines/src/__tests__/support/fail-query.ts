import pg from 'pg';

/**
 * Makes the first `times` statements whose SQL matches `match` reject with
 * `error` before they reach Postgres, for every pg client in this test
 * process. Every other statement goes out as usual. Returns the function that
 * puts `query` back; call it in a `finally`.
 *
 * Why it exists: TASK-1041's acceptance needs the real election statement
 * (`pg_try_advisory_lock`) to fail once, with the real pool and Kysely's
 * release-on-throw (`provideConnection`'s `finally`) running for real. A fake
 * `db` can only pretend the checkout failed; this fails the query itself, on a
 * pooled connection. It does not by itself prove that connection went back:
 * on a pool with spare slots a leaked one goes unnoticed. To prove release,
 * run the test on a `max: 1` pool (see `repeat-admission-pool.test.ts`).
 *
 * Only the promise form, `client.query(sql, params)`, is matched: that is the
 * only form Kysely calls.
 */
export function failQueries(match: RegExp, error: unknown, times = 1): () => void {
  const proto = pg.Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
  const original = proto.query;
  let remaining = times;
  proto.query = function failingQuery(this: unknown, ...args: unknown[]): unknown {
    if (remaining > 0 && typeof args[0] === 'string' && match.test(args[0])) {
      remaining -= 1;
      return Promise.reject(error);
    }
    return original.apply(this, args);
  };
  return () => { proto.query = original; };
}

/**
 * The commit that follows a statement matching `match` on the same connection goes through, and its answer is lost: the
 * caller gets `error`, as it does when a connection drops at that moment. Once. Returns the function that puts `query`
 * back.
 */
export function loseCommitAnswer(match: RegExp, error: unknown): () => void {
  const proto = pg.Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
  const original = proto.query;
  const matched = new WeakSet<object>();
  let lost = false;
  proto.query = function forgetfulQuery(this: object, ...args: unknown[]): unknown {
    const text = typeof args[0] === 'string' ? args[0] : '';
    if (match.test(text)) matched.add(this);
    if (lost || text !== 'commit' || !matched.has(this)) return original.apply(this, args);
    lost = true;
    return (original.apply(this, args) as Promise<unknown>).then(() => { throw error; });
  };
  return () => { proto.query = original; };
}
