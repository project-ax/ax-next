import { isCompositesFile } from '../lib/composites.js';

const UI_PACKAGE = '@project-ax/ui';

/** `TaskReadingBlock` is a component name; `SPARK_W` and `formatWeek` are not. */
const isComponentName = (n) => /^[A-Z]/.test(n) && /[a-z]/.test(n);
const isUpper = (n) => /^[A-Z]/.test(n);

const TS_WRAPPERS = new Set(['TSAsExpression', 'TSSatisfiesExpression', 'TSNonNullExpression']);

/** The expression under `as`, `satisfies` and `!`. */
function unwrap(node) {
  while (node && TS_WRAPPERS.has(node.type)) node = node.expression;
  return node;
}

const COMPONENT_INITS = new Set(['ArrowFunctionExpression', 'FunctionExpression', 'ClassExpression', 'CallExpression']);

/**
 * Is the exported binding `name`, initialized with `init`, a component? A mixed-case name always is.
 * An all-caps one (`KPI`) is when it is made by a function, class or call; `SPARK_W = 96` is not.
 */
const isComponentBinding = (name, init) => isComponentName(name) || (isUpper(name) && COMPONENT_INITS.has(unwrap(init)?.type));

/** Every identifier a destructuring pattern binds. */
function patternNames(node, out = []) {
  if (!node) return out;
  switch (node.type) {
    case 'Identifier':
      out.push(node);
      break;
    case 'ObjectPattern':
      for (const p of node.properties) patternNames(p.type === 'RestElement' ? p.argument : p.value, out);
      break;
    case 'ArrayPattern':
      for (const e of node.elements) patternNames(e, out);
      break;
    case 'RestElement':
      patternNames(node.argument, out);
      break;
    case 'AssignmentPattern':
      patternNames(node.left, out);
      break;
    default:
      break;
  }
  return out;
}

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
    /** top-level `let`/`var` name -> its declarator: never a composite, which is a `const` */
    const topLets = new Map();
    /** top-level function and class declaration names */
    const topDecls = new Set();
    /** [exportedName, localName, node] for `export { … }` without a source */
    const listed = [];

    function checkConst(name, init, node) {
      const report = (messageId) => context.report({ node, messageId, data: { name } });
      const call = unwrap(init);
      if (!call || call.type !== 'CallExpression' || call.callee.type !== 'Identifier' || !callees.has(call.callee.name)) {
        return report('useDefineComposite');
      }
      const arg = unwrap(call.arguments[0]);
      if (call.arguments.length !== 1 || arg.type !== 'ObjectExpression' || arg.properties.some((p) => p.type === 'SpreadElement')) {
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
        for (const d of node.declarations) {
          if (d.id.type === 'Identifier') (node.kind === 'const' ? topConsts : topLets).set(d.id.name, d);
        }
      },
      'Program > FunctionDeclaration, Program > ClassDeclaration'(node) {
        if (node.id) topDecls.add(node.id.name);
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
            // `export { Grid as default }` is a default export by another name.
            if (exported === 'default') context.report({ node: s, messageId: 'namedExportsOnly' });
            else if (isUpper(exported)) listed.push([exported, s.local.name, s]);
          }
        } else if (d.type === 'VariableDeclaration') {
          for (const decl of d.declarations) {
            if (decl.id.type === 'Identifier') {
              if (isComponentBinding(decl.id.name, decl.init)) checkConst(decl.id.name, decl.init, decl);
            } else {
              // A destructured export is never `defineComposite(…)`, so an uppercase name it binds is a plain export.
              for (const id of patternNames(decl.id)) {
                if (isUpper(id.name)) context.report({ node: id, messageId: 'useDefineComposite', data: { name: id.name } });
              }
            }
          }
        } else if ((d.type === 'FunctionDeclaration' || d.type === 'ClassDeclaration') && d.id && isUpper(d.id.name)) {
          context.report({ node: d, messageId: 'useDefineComposite', data: { name: d.id.name } });
        }
      },
      'Program:exit'() {
        for (const [exported, local, node] of listed) {
          const decl = topConsts.get(local);
          if (decl) {
            if (isComponentBinding(exported, decl.init)) checkConst(exported, decl.init, node);
            continue;
          }
          const other = topLets.get(local);
          // A let/var all-caps constant passes; a function, class, mixed-case name or re-exported import is no composite.
          if (other && !isComponentBinding(exported, other.init)) continue;
          context.report({ node, messageId: 'useDefineComposite', data: { name: exported } });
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
