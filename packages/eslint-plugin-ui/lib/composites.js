import path from 'node:path';

const COMPOSITES_SEGMENT = /(^|\/)src\/composites(\/|$)/;

function toPosix(p) {
  return String(p ?? '').split('\\').join('/');
}

/** True when the path has a `src/composites/` segment at any depth. */
export function isCompositesFile(filename) {
  return COMPOSITES_SEGMENT.test(toPosix(filename).replace(/\/?$/, '/'));
}

/**
 * Does an import of `source`, written in the file `filename`, land in
 * `src/composites/`? `@/composites[/…]` always does; a relative source is
 * resolved against the importing file's directory. Without a directory
 * (RuleTester's `<input>`) a relative source can't be resolved, so it doesn't.
 */
export function importsFromComposites(source, filename) {
  if (typeof source !== 'string') return false;
  if (source === '@/composites' || source.startsWith('@/composites/')) return true;
  if (!source.startsWith('.')) return false;
  const file = toPosix(filename);
  if (!file.includes('/')) return false;
  const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(file), source));
  return isCompositesFile(resolved);
}
