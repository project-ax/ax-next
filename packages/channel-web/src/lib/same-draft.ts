/**
 * Whether two drafts an editor holds are the same: the connector editors' "is anything unsaved?" check.
 *
 * Compared as plain data with every object's keys in order, so two drafts built by different spreads (the loaded one
 * and one the admin edited back) compare equal. Arrays keep their order: a reordered list is a change.
 */
export function sameDraft<T>(a: T, b: T): boolean {
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

/** The value with every object's keys in order. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(Object.keys(record).sort().map((key) => [key, canonical(record[key])]));
  }
  return value;
}
