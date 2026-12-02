import { importsFromComposites } from '../lib/composites.js';

const UI_PACKAGE = '@project-ax/ui';

/** The static text of a `reason` attribute value, or undefined when it isn't static. */
function staticText(value) {
  if (!value) return undefined; // bare `reason`
  if (value.type === 'Literal') return typeof value.value === 'string' ? value.value : undefined;
  if (value.type !== 'JSXExpressionContainer') return undefined;
  const e = value.expression;
  if (e.type === 'Literal') return typeof e.value === 'string' ? e.value : undefined;
  if (e.type === 'TemplateLiteral' && e.expressions.length === 0) return e.quasis[0]?.value.cooked ?? undefined;
  return undefined;
}

const isAttr = (a, name) => a.type === 'JSXAttribute' && a.name.type === 'JSXIdentifier' && a.name.name === name;

function isIgnorable(child) {
  if (child.type === 'JSXText') return child.value.trim() === '';
  return child.type === 'JSXExpressionContainer' && child.expression.type === 'JSXEmptyExpression';
}

/** @type {import('eslint').Rule.RuleModule} */
export default {
  meta: {
    type: 'problem',
    docs: { description: 'CustomSection needs a static reason and wraps exactly one composite.' },
    schema: [],
    messages: {
      missingReason: 'CustomSection needs reason="…": one sentence saying what @project-ax/ui is missing here.',
      staticReason: "CustomSection's reason must be a plain string, so it can be read without running the code.",
      oneComposite:
        'CustomSection wraps exactly one composite — a single <Component /> from src/composites/, with no markup, text, fragment or {expression} around it.',
      notComposite:
        '<{{name}}> is not imported from src/composites/. CustomSection wraps only a composite (defineComposite in src/composites/).',
      directProps: 'Pass CustomSection its reason and its one composite child directly, not through a spread or a children prop.',
    },
  },
  create(context) {
    const filename = context.filename ?? '';
    /** local name -> { source, typeOnly, imported } */
    const imports = new Map();
    const sectionNames = new Set(['CustomSection']);
    /** local names of `import * as UI from '@project-ax/ui'` */
    const uiNamespaces = new Set();
    const elements = [];

    return {
      ImportDeclaration(node) {
        const source = node.source.value;
        for (const s of node.specifiers) {
          const typeOnly = node.importKind === 'type' || s.importKind === 'type';
          const imported = s.type === 'ImportSpecifier' ? (s.imported.name ?? s.imported.value) : undefined;
          imports.set(s.local.name, { source, typeOnly });
          if (source === UI_PACKAGE && imported === 'CustomSection' && !typeOnly) sectionNames.add(s.local.name);
          if (source === UI_PACKAGE && s.type === 'ImportNamespaceSpecifier' && !typeOnly) uiNamespaces.add(s.local.name);
        }
      },
      JSXElement(node) {
        elements.push(node);
      },
      'Program:exit'() {
        for (const el of elements) {
          const n = el.openingElement.name;
          if (n.type === 'JSXIdentifier' && sectionNames.has(n.name)) check(el);
          // <UI.CustomSection> through `import * as UI from '@project-ax/ui'`.
          else if (
            n.type === 'JSXMemberExpression' &&
            n.object.type === 'JSXIdentifier' &&
            uiNamespaces.has(n.object.name) &&
            n.property.name === 'CustomSection'
          ) {
            check(el);
          }
        }
      },
    };

    function check(el) {
      const open = el.openingElement;
      // The tag's last character: reports sort after the attribute-level ones.
      const end = open.loc.end;
      const tagEnd = { start: { line: end.line, column: Math.max(0, end.column - 1) }, end };
      const report = (messageId, extra) => context.report({ loc: tagEnd, messageId, ...extra });

      for (const a of open.attributes) {
        if (a.type === 'JSXSpreadAttribute' || isAttr(a, 'children')) {
          context.report({ node: a, messageId: 'directProps' });
        }
      }

      const reasonAttr = open.attributes.find((a) => isAttr(a, 'reason'));
      if (!reasonAttr) {
        report('missingReason');
      } else {
        const text = staticText(reasonAttr.value);
        if (text === undefined) report('staticReason');
        else if (text.trim() === '') report('missingReason');
      }

      const kids = el.children.filter((c) => !isIgnorable(c));
      const only = kids[0];
      if (kids.length !== 1 || only.type !== 'JSXElement') return report('oneComposite');

      const cn = only.openingElement.name;
      if (cn.type === 'JSXMemberExpression') {
        let root = cn;
        while (root.type === 'JSXMemberExpression') root = root.object;
        return report('notComposite', { data: { name: `${root.name}.${cn.property.name}` } });
      }
      if (cn.type !== 'JSXIdentifier' || !/^[A-Z]/.test(cn.name)) return report('oneComposite');
      const imp = imports.get(cn.name);
      if (!imp || imp.typeOnly || !importsFromComposites(imp.source, filename)) {
        report('notComposite', { data: { name: cn.name } });
      }
    }
  },
};
