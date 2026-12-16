/** @type {import('eslint').Rule.RuleModule} */
export default {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow className/class on JSX elements in app UI code.' },
    // `intrinsicOnly: true` reports className/class on lowercase intrinsic
    // elements (<div>, <button>) only, not on components (<Button>) or member
    // expressions (<Foo.Bar>). That was the migration's narrowing; channel-web
    // runs without it since S8-6, so className is reported on every element.
    schema: [
      {
        type: 'object',
        properties: { intrinsicOnly: { type: 'boolean' } },
        additionalProperties: false,
      },
    ],
    messages: {
      noClassname:
        "Pages don't style elements. Use a component from @project-ax/ui (Stack, Inline, Text, …). If none fits, put the markup in a composite in src/composites/ and wrap it in <CustomSection reason=\"…\"> on the page.",
    },
  },
  create(context) {
    const intrinsicOnly = context.options[0]?.intrinsicOnly === true;
    return {
      JSXAttribute(node) {
        if (intrinsicOnly) {
          const el = node.parent?.name;
          if (el?.type !== 'JSXIdentifier' || !/^[a-z]/.test(el.name)) return;
        }
        if (node.name.type === 'JSXIdentifier' && (node.name.name === 'className' || node.name.name === 'class')) {
          context.report({ node, messageId: 'noClassname' });
        }
      },
    };
  },
};
