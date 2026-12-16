const REPLACEMENTS = {};
const add = (tags, text) => {
  for (const t of tags.split('|')) REPLACEMENTS[t] = text;
};
add('div|section|article|header', 'Stack / Inline / Section / AppShell');
add('aside', 'Sidebar');
add('main', 'AppShell (or FocusPage / BasePage for a page with no shell)');
add('footer', 'Sidebar (its footer slot)');
add('nav', 'Sidebar / NavSection');
add('span|p', 'Text');
add('h2|h3|h4|h5|h6', 'Section / Heading');
add('h1', "a page type's title (ListPage, SettingsPage, DetailPage, WorkspacePage, FocusPage or BasePage)");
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
add('a', 'ExternalLink, or Button / IconButton with `href`, or NavItem');
add('hr', 'Divider');
add('code', 'Text role="code" / CodeBlock');
add('details|summary', 'Disclosure');
add('dialog', 'FormDialog / ConfirmAction');
add('svg', 'Icon / StatusMark');

/** @type {import('eslint').Rule.RuleModule} */
export default {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow raw layout/text/form/media elements in app UI code.' },
    // `elements` narrows the check to a subset of the table. Omitted = every
    // tag in the table, which is channel-web's setting since S8-6. Phrasing
    // tags that carry meaning rather than layout (strong, em, s, q, bdi, br)
    // are deliberately absent; no-classname keeps them unstyled.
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
