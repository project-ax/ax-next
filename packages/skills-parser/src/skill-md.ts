import { DEFAULT_SCHEMA, dump as yamlDump, load as yamlLoad, Type } from 'js-yaml';

/**
 * The text of a SKILL.md an agent will read: the manifest between its `---`
 * fences, then the body.
 *
 * The one place this text is put together, because the fences are easy to get
 * wrong. The agent CLI ends the manifest at the first `---` ANYWHERE, not only
 * at the start of a line. With `Meeting notes --- short` as a description, the
 * rest of the description became the start of the body: instructions the model
 * follows, and a shell command if it held one. So nothing between the fences
 * ever contains `---`, whoever wrote it and wherever in the manifest it is.
 *
 * A manifest without `---` is kept as it was written. One with it is written out
 * again with the same keys and values, and without its comments.
 */
export function buildSkillMd(manifestYaml: string, bodyMd: string): string {
  const manifest = manifestYaml.includes('---') ? withoutFences(manifestYaml) : manifestYaml;
  return `---\n${manifest}${manifest.endsWith('\n') ? '' : '\n'}---\n${bodyMd}`;
}

// js-yaml writes text plain when it can, keys included. A type that claims any
// text with `--` in it makes js-yaml put that text in quotes, so that it isn't
// read back as this type. Nothing is ever read with this schema.
const QUOTE_DASHES = DEFAULT_SCHEMA.extend({
  implicit: [
    new Type('tag:ax,2026:dashes', {
      kind: 'scalar',
      resolve: (text: unknown) => typeof text === 'string' && text.includes('--'),
    }),
  ],
});

function withoutFences(manifestYaml: string): string {
  let doc: unknown;
  try {
    doc = yamlLoad(manifestYaml);
  } catch {
    // We check a manifest before storing it, so this one was broken some other
    // way. Nobody can read its values, but it must still end where we say.
    return manifestYaml.replace(/-{3,}/g, '--');
  }
  // `forceQuotes` also rules out the block styles, which can't hold an escape.
  // Aliases stay aliases (no `noRefs`): written out, a few nested ones are
  // gigabytes. `flowLevel` keeps everything under a top-level key on one line: a
  // line per item, indented by its depth, can grow 12 times over.
  const quoted = yamlDump(doc, {
    schema: QUOTE_DASHES,
    forceQuotes: true,
    quotingType: '"',
    lineWidth: -1,
    flowLevel: 1,
  });
  // Every `--` is now inside double quotes, where `\u002d` is a dash.
  return quoted.replace(/--/g, '-\\u002d');
}
