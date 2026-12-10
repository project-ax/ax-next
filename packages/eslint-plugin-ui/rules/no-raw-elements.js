const REPLACEMENTS = {};
const add = (tags, text) => {
  for (const t of tags.split('|')) REPLACEMENTS[t] = text;
};
add('div|section|article|header', 'Stack / Inline / Section / AppShell');
add('aside', 'Sidebar');
add('main', 'AppShell');
add('footer', 'Sidebar (its footer slot)');
add('nav', 'Sidebar / NavSection');
add('span|p', 'Text');
add('h1|h2|h3|h4|h5|h6', 'PageHeader / Section / Heading');
add('ul|ol|li', 'List / ListRow');
add('dl|dt|dd', 'KeyValueList');
add('time', 'Timestamp');
add('button', 'Button / IconButton');
add('input', 'TextField / Checkbox / Switch / RadioGroup / FilePicker');
add('textarea', 'TextArea / Composer');
add('select', 'Select');
add('label', "a field component's `label`");
add('form', 'Form');
add('fieldset|legend', 'Fieldset / RadioGroup');
add('table|thead|tbody|tr|td|th', 'DataTable');
add('img', 'Image');
add('iframe', 'Frame');
add('progress', 'Progress');
add('pre', 'CodeBlock');

/** @type {import('eslint').Rule.RuleModule} */
export default {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow raw layout/text/form/media elements in app UI code.' },
    // `elements` narrows the check to the tags whose replacements have
    // shipped (the list widens per area in S3–S8; see the roadmap). Omitted =
    // every tag below.
    schema: [
      {
        type: 'object',
        properties: {
          elements: { type: 'array', items: { enum: Object.keys(REPLACEMENTS) }, uniqueItems: true },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      noRawElement: 'Raw <{{tag}}> is not allowed in app UI. Use {{replacement}} from @project-ax/ui.',
    },
  },
  create(context) {
    const only = context.options[0]?.elements;
    const checked = new Set(only ?? Object.keys(REPLACEMENTS));
    return {
      JSXOpeningElement(node) {
        if (node.name.type !== 'JSXIdentifier') return;
        const tag = node.name.name;
        if (!checked.has(tag)) return;
        context.report({ node, messageId: 'noRawElement', data: { tag, replacement: REPLACEMENTS[tag] } });
      },
    };
  },
};
