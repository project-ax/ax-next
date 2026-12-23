// How much of a pasted compose file the importer will read (see the BOUNDED
// WORK bullet in compose-translate.ts). Package-internal: not from index.ts.

/** Most service names a file may have, in any profile: sentry self-hosted, the biggest real file we know, has ~70. */
export const COMPOSE_SERVICES_MAX = 128;

/** Most distinct profiles a file may name: each profile is a picker option. */
export const COMPOSE_PROFILES_MAX = 64;

/** Most the services block may cost by {@link expandedSize}: a sentry-like file is ~73K, an honest 541 KB file ~511K. */
export const COMPOSE_EXPANDED_MAX = 1_000_000;

/** What reading `root` can cost at most: 1 for the root, 1 per array element and
 *  per mapping entry, plus the length of every string and key — counted again
 *  each time a shared value is reached, so a YAML alias costs a full copy, an
 *  alias bomb its full expansion, and a cycle never ends. Stops at the first
 *  total past `max` and returns it. Iterative: depth costs nothing. */
export function expandedSize(root: unknown, max: number): number {
  let total = 1;
  const stack: unknown[] = [root];
  while (stack.length > 0 && total <= max) {
    const x = stack.pop();
    if (typeof x === 'string') total += x.length;
    else if (Array.isArray(x)) {
      total += x.length; // paid before pushing, so the stack never outgrows the budget
      if (total <= max) for (const el of x) stack.push(el);
    } else if (x !== null && typeof x === 'object') {
      const keys = Object.keys(x);
      total += keys.length;
      for (const k of keys) total += k.length;
      if (total <= max) for (const k of keys) stack.push((x as Record<string, unknown>)[k]);
    }
  }
  return total;
}
