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

// With no options the rule is default-deny: every lowercase (intrinsic) JSX tag is reported
// except these phrasing tags. Each carries meaning, not layout; no-classname keeps them
// unstyled, and no part keeps the size of the words around them.
const ALLOWED = new Set([
  'strong', // importance
  'em', // stress emphasis
  's', // no longer accurate
  'q', // inline quotation
  'bdi', // isolates untrusted names (agent, connector, user) from the surrounding text direction
  'br', // a line break inside one piece of text
]);

/** @type {import('eslint').Rule.RuleModule} */
export default {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow raw intrinsic elements in app UI code.' },
    // Omitted options = default-deny (channel-web's setting since S8-6): every intrinsic tag
    // except ALLOWED. A tag in REPLACEMENTS names its part; any other tag (style, link,
    // object, embed, video, b, small, blockquote, ...) gets the generic message.
    // `elements` narrows the check to a subset of the table.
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
      notPageElement:
        '<{{tag}}> is not a page element: use a @project-ax/ui part (see the ax-ui skill), or a composite in src/composites/.',
    },
  },
  create(context) {
    const only = context.options[0]?.elements;
    const checked = only ? new Set(only) : null;
    return {
      JSXOpeningElement(node) {
        if (node.name.type !== 'JSXIdentifier') return;
        const tag = node.name.name;
        // React treats a lowercase JSX name as an intrinsic (DOM) element.
        if (!/^[a-z]/.test(tag)) return;
        if (checked ? !checked.has(tag) : ALLOWED.has(tag)) return;
        if (Object.hasOwn(REPLACEMENTS, tag)) {
          context.report({ node, messageId: 'noRawElement', data: { tag, replacement: REPLACEMENTS[tag] } });
        } else {
          context.report({ node, messageId: 'notPageElement', data: { tag } });
        }
      },
    };
  },
};
