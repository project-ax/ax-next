// The brand defineComposite stamps on its components, so CustomSection can tell a composite from inline markup.
// Symbol.for keeps it identical across duplicated module copies (e.g. a bundler splitting the package).
export const COMPOSITE = Symbol.for('@project-ax/ui/composite');

export function isComposite(type: unknown): boolean {
  return typeof type === 'function' && (type as unknown as Record<symbol, unknown>)[COMPOSITE] === true;
}
