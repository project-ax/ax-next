import { isCompositesFile } from '../lib/composites.js';

const UI_PACKAGE = '@project-ax/ui';

/** `TaskReadingBlock` is a component name; `SPARK_W` and `formatWeek` are not. */
const isComponentName = (n) => /^[A-Z]/.test(n) && /[a-z]/.test(n);

/** The string a node statically is, or undefined. */
function staticString(node) {
  if (!node) return undefined;
  if (node.type === 'Literal') return typeof node.value === 'string' ? node.value : undefined;
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0) return node.quasis[0]?.value.cooked ?? undefined;
  return undefined;
}

function prop(obj, name) {
  return obj.properties.find(
    (p) =>
      p.type === 'Property' &&
      !p.computed &&
      ((p.key.type === 'Identifier' && p.key.name === name) || (p.key.type === 'Literal' && p.key.value === name)),
  );
}

/** @type {import('eslint').Rule.RuleModule} */
export default {
  meta: {
    type: 'problem',
    docs: { description: 'Composites are made with a static defineComposite({ name, purpose, render }) in src/composites/.' },
    schema: [],
    messages: {
      useDefineComposite:
        'Components exported from src/composites/ are made with defineComposite({ name, purpose, render }): export const {{name}} = defineComposite({…}).',
      staticDefinition: 'Pass defineComposite an object literal, so its name and purpose can be read without running the code.',
      nameMismatch: 'defineComposite\'s name must be the string "{{name}}" — the name it is exported as.',
      missingPurpose: 'defineComposite needs purpose: one plain-string sentence saying what this composite shows.',
      namedExportsOnly: 'Export each composite by name from its own file: no default exports or re-exports in src/composites/.',
      outsideComposites: 'defineComposite belongs in src/composites/. Define the composite there and import it.',
    },
  },
  create(context) {
    const inComposites = isCompositesFile(context.filename ?? '');
    const callees = new Set(['defineComposite']);
    const calls = [];
    /** top-level `const` name -> its declarator */
    const topConsts = new Map();
    /** [exportedName, localName, node] for `export { … }` without a source */
    const listed = [];

    function checkConst(name, init, node) {
      const report = (messageId) => context.report({ node, messageId, data: { name } });
      if (!init || init.type !== 'CallExpression' || init.callee.type !== 'Identifier' || !callees.has(init.callee.name)) {
        return report('useDefineComposite');
      }
      const arg = init.arguments[0];
      if (init.arguments.length !== 1 || arg.type !== 'ObjectExpression' || arg.properties.some((p) => p.type === 'SpreadElement')) {
        return report('staticDefinition');
      }
      if (staticString(prop(arg, 'name')?.value) !== name) return report('nameMismatch');
      if ((staticString(prop(arg, 'purpose')?.value) ?? '').trim() === '') return report('missingPurpose');
    }

    return {
      ImportDeclaration(node) {
        if (node.source.value !== UI_PACKAGE || node.importKind === 'type') return;
        for (const s of node.specifiers) {
          if (s.type !== 'ImportSpecifier' || s.importKind === 'type') continue;
          if ((s.imported.name ?? s.imported.value) === 'defineComposite') callees.add(s.local.name);
        }
      },
      CallExpression(node) {
        calls.push(node);
      },
      'Program > VariableDeclaration'(node) {
        if (node.kind !== 'const') return;
        for (const d of node.declarations) if (d.id.type === 'Identifier') topConsts.set(d.id.name, d);
      },
      ExportDefaultDeclaration(node) {
        if (inComposites) context.report({ node, messageId: 'namedExportsOnly' });
      },
      ExportAllDeclaration(node) {
        if (inComposites && node.exportKind !== 'type') context.report({ node, messageId: 'namedExportsOnly' });
      },
      ExportNamedDeclaration(node) {
        if (!inComposites || node.exportKind === 'type') return;
        if (node.source) return context.report({ node, messageId: 'namedExportsOnly' });
        const d = node.declaration;
        if (!d) {
          for (const s of node.specifiers) {
            if (s.exportKind === 'type') continue;
            const exported = s.exported.name ?? s.exported.value;
            if (isComponentName(exported)) listed.push([exported, s.local.name, s]);
          }
        } else if (d.type === 'VariableDeclaration') {
          for (const decl of d.declarations) {
            if (decl.id.type === 'Identifier' && isComponentName(decl.id.name)) checkConst(decl.id.name, decl.init, decl);
          }
        } else if ((d.type === 'FunctionDeclaration' || d.type === 'ClassDeclaration') && d.id && isComponentName(d.id.name)) {
          context.report({ node: d, messageId: 'useDefineComposite', data: { name: d.id.name } });
        }
      },
      'Program:exit'() {
        for (const [exported, local, node] of listed) {
          const decl = topConsts.get(local);
          if (decl) checkConst(exported, decl.init, node);
          else context.report({ node, messageId: 'useDefineComposite', data: { name: exported } });
        }
        if (inComposites) return;
        for (const c of calls) {
          if (c.callee.type === 'Identifier' && callees.has(c.callee.name)) {
            context.report({ node: c, messageId: 'outsideComposites' });
          }
        }
      },
    };
  },
};
