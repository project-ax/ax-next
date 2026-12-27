import * as yaml from 'js-yaml';

/**
 * YAML read and written out again without changing its numbers and dates.
 *
 * As JavaScript values `1.0` comes back as `1`, a 20-digit id loses its last
 * digits and `2024-01-01` becomes a point in time. Here each of them stays the
 * text its author wrote. Anything that rewrites a manifest, or compares two,
 * goes through these. To use the values, `parseSkillManifest`.
 */
export function loadAsWritten(text: string): unknown {
  try {
    return yaml.load(text, { schema: AS_WRITTEN });
  } catch {
    // `3.50` and `"3.50"` are two keys to js-yaml, and one if both keep their
    // text. A manifest like that was accepted, so read its keys js-yaml's way.
    // Text that is really broken throws again here.
    return yaml.load(text, { schema: AS_WRITTEN_BUT_KEYS });
  }
}

/** {@link loadAsWritten} the other way round. */
export function dumpAsWritten(value: unknown, options: yaml.DumpOptions = {}): string {
  return yaml.dump(value, { ...options, schema: AS_WRITTEN });
}

/** A number or a date, as it was written. */
class Written {
  // Private, so that js-yaml finds nothing in it to merge into a mapping.
  readonly #text: string;
  readonly #key: string;
  constructor(text: string, key: string) {
    this.#text = text;
    this.#key = key;
  }
  get text(): string {
    return this.#text;
  }
  /** What it is called when it is a key. js-yaml only asks a class that has a name of its own. */
  toString(): string {
    return this.#key;
  }
  get [Symbol.toStringTag](): string {
    return 'Written';
  }
}

export class WrittenNumber extends Written {}

/** js-yaml exports its types, but its type declarations leave them out. */
const { types } = yaml as unknown as { types: Record<'int' | 'float' | 'timestamp', yaml.Type> };

function schema(keyOf: (text: string, type: yaml.Type) => string): yaml.Schema {
  // Each takes the place of js-yaml's own type, because the tag is the same.
  const written = (name: keyof typeof types, As: typeof Written): yaml.Type =>
    new yaml.Type(`tag:yaml.org,2002:${name}`, {
      kind: 'scalar',
      // js-yaml's own rule, so text that only looks like a number still gets its quotes.
      resolve: types[name].resolve,
      construct: (text: string) => new As(text, keyOf(text, types[name])),
      // js-yaml makes plain numbers of its own when bytes (`!!binary`) are merged into a mapping.
      predicate: (value) => value instanceof Written || typeof value === 'number',
      represent: (value) => (value instanceof Written ? value.text : String(value)),
    });
  return yaml.DEFAULT_SCHEMA.extend({
    implicit: [written('int', WrittenNumber), written('float', WrittenNumber), written('timestamp', Written)],
  });
}

const AS_WRITTEN = schema((text) => text);
const AS_WRITTEN_BUT_KEYS = schema((text, type) => String(type.construct(text)));
